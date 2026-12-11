import { createHash } from 'node:crypto'
import { realpath, lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fail, type Proof, type Task } from './state.js'

export const blocks = (text: string) => [{ type: 'text', text }]
export function roleOf(ctx: any, a: any) {
  return ctx.agentPresets.presetForSession(a.session)
}
export function capacity(ctx: any, a: any) {
  return typeof ctx.subagents.capacityOf === 'function' ? ctx.subagents.capacityOf(a) : undefined
}
export function overlaps(a: string, b: string) {
  return (
    a === b ||
    a.startsWith(b.endsWith(path.sep) ? b : b + path.sep) ||
    b.startsWith(a.endsWith(path.sep) ? a : a + path.sep)
  )
}
/** Only inspect directory metadata for the cwd supplied by DSH. A model cannot supply a host path. */
export async function checkoutOf(ctx: any, a: any) {
  const selected = ctx.workingDirectory.get(a.session)
  if (!path.isAbsolute(selected)) fail('DSH did not supply an absolute working directory')
  const cwd = await realpath(selected)
  let dir = cwd,
    checkout = cwd
  for (;;) {
    try {
      await lstat(path.join(dir, '.git'))
      checkout = dir
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    const upper = path.dirname(dir)
    if (upper === dir) break
    dir = upper
  }
  return { cwd, checkout: process.platform === 'win32' ? checkout.toLowerCase() : checkout }
}

const folded = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
async function gitPointer(file: string) {
  const s = await lstat(file)
  if (!s.isFile() || s.size > 8192) fail('invalid worktree metadata')
  return (await readFile(file, 'utf8')).trim()
}
/** Select by a native, owned worktree record, never an arbitrary model-provided cwd. */
export async function assignedCheckout(ctx: any, a: any, branch?: string) {
  const current = await checkoutOf(ctx, a)
  if (!branch) return current
  const query = ctx.get('sessionQuery')
  if (!ctx.get('worktrees') || !query) fail('worktree selection requires native worktrees and sessionQuery')
  const obs = await query.observeSession(a.id)
  let wt: any
  try {
    wt = obs.projections?.values.worktree?.find((e: any) => e.owned && e.worktree.branch === branch)?.worktree
  } finally {
    obs[Symbol.dispose]()
  }
  if (!wt || folded(await realpath(wt.repositoryRoot)) !== folded(current.checkout))
    fail('requested branch is not a worktree owned by this session/check-out')
  const target = await realpath(wt.path),
    root = folded(current.checkout)
  if (folded(target) !== folded(path.resolve(wt.path)) || !folded(target).startsWith(root + path.sep))
    fail('worktree path moved or is outside the approved checkout')
  const marker = path.join(target, '.git'),
    ptr = await gitPointer(marker)
  if (!ptr.startsWith('gitdir: ')) fail('not a registered linked worktree')
  const admin = await realpath(path.resolve(target, ptr.slice(8))),
    pool = await realpath(path.join(current.checkout, '.git', 'worktrees'))
  if (
    folded(path.dirname(admin)) !== folded(pool) ||
    folded(await realpath(await gitPointer(path.join(admin, 'gitdir')))) !== folded(marker) ||
    (await gitPointer(path.join(admin, 'HEAD'))) !== `ref: refs/heads/${branch}`
  )
    fail('worktree identity or branch does not match DSH record')
  return { cwd: target, checkout: folded(target) }
}
/** Observe a real turn without materializing or waking the child Agent. */
export async function observedTurn(ctx: any, id: string) {
  const query = ctx.get('sessionQuery')
  if (!query?.observeSession) return undefined
  const obs = await query.observeSession(id, { projectionMode: 'none' })
  try {
    const stored = obs.events.slice(0, obs.persistedEventCount ?? obs.events.length),
      start = stored.findLastIndex((e: any) => e.type === 'turn/start')
    if (start < 0) return undefined
    const events = stored.slice(start),
      turn = events[0].data.turn,
      end = events.findLast((e: any) => e.type === 'turn/end' && e.data.turn === turn)
    const human = events.some((e: any) => e.type === 'user/message' && e.data.source?.kind === 'user')
    const answer = events.findLast(
      (e: any) =>
        e.type === 'assistant/message' &&
        e.data.turn === turn &&
        e.data.message?.content?.some((p: any) => p.type === 'text' && p.text?.trim()),
    )
    const summary = (answer?.data.message.content ?? [])
      .filter((p: any) => p.type === 'text')
      .map((p: any) => p.text)
      .join('\n')
      .slice(0, 6000)
    return { turn, human, summary, reason: end?.data.reason?.kind, seq: stored.length, events }
  } finally {
    obs[Symbol.dispose]()
  }
}

export async function logSlice(session: any, start: number) {
  if (typeof session.readEvents === 'function') return session.readEvents(start)
  if (typeof session.snapshotEvents === 'function') return session.snapshotEvents(start)
  return fail('native session log reader unavailable; cannot verify evidence')
}
const allowedProof = new Set([
  'read',
  'read_image',
  'ls',
  'grep',
  'glob',
  'list_files',
  'search',
  'edit',
  'write',
  'apply_patch',
  'bash',
  'pwsh',
])
/** Store references, not arbitrary repository contents, shell output or secret-bearing arguments. */
export async function capture(session: any, from: number) {
  const events: any[] = await logSlice(session, from),
    calls = new Map<string, any>()
  let turn = 0,
    human = false
  const proof: Proof[] = []
  for (const { seq, type, data } of events) {
    if (type === 'turn/start') {
      turn = data.turn
      human = false
    }
    if (type === 'user/message' && data.source?.kind === 'user') human = true
    if (type === 'tool/call') calls.set(data.callId, data)
    if (type !== 'tool/result') continue
    const msg = data.message,
      c = calls.get(msg.toolCallId)
    if (!c || !allowedProof.has(c.name)) continue
    const p: Proof = { seq, turn: data.turn, tool: c.name, ok: !msg.isError && !data.error }
    if (c.name === 'pwsh' || c.name === 'bash') {
      let args: any
      try {
        args = JSON.parse(c.arguments)
      } catch {
        args = {}
      }
      const output = (msg.content ?? [])
        .filter((x: any) => x.type === 'text')
        .map((x: any) => x.text)
        .join('\n')
      p.command = createHash('sha256')
        .update(JSON.stringify([c.name, args.command ?? null, args.workdir ?? null]))
        .digest('hex')
        .slice(0, 20)
      p.pending = !!args.run_in_background || /\[still running after [^\n]+\]\s*$/.test(output)
      const status = output.match(/\[exit code:\s*(-?\d+)\]\s*$/i)
      if (status) p.exit = Number(status[1])
      else if (
        p.ok &&
        !p.pending &&
        !/\[(?:timed out|killed by signal|stopped:|sandbox denied)/i.test(output)
      )
        p.exit = 0
      p.ok = p.ok && !p.pending && p.exit === 0
    }
    proof.push(p)
  }
  // Do not discard an earlier failing check just because a long run filled the evidence window.
  const checks = new Map<string, Proof>()
  for (const p of proof) if (p.command) checks.set(p.command, p)
  const fileProof = proof.filter((p) => !p.command)
  const recent = new Map(fileProof.slice(-24).map((p) => [p.seq, p]))
  for (const p of [
    fileProof.findLast((p) => p.ok && ['write', 'edit', 'apply_patch'].includes(p.tool)),
    fileProof.findLast((p) => p.ok && ['read', 'read_image'].includes(p.tool)),
  ])
    if (p) recent.set(p.seq, p)
  return {
    seq: session.seq,
    turn,
    answeredInCrew: human,
    proof: [...recent.values(), ...checks.values()].sort((a, b) => a.seq - b.seq),
  }
}
export function rememberProof(t: Task, proof: Proof[]) {
  const failed = new Set(t.failedChecks)
  for (const p of proof) {
    if (p.command) {
      if (p.ok) failed.delete(p.command)
      else failed.add(p.command)
    }
    if (!p.ok) continue
    if (['edit', 'write', 'apply_patch'].includes(p.tool)) t.lastChange = p
    if (p.exit === 0 || p.tool === 'read' || p.tool === 'read_image') t.lastCheck = p
  }
  t.failedChecks = [...failed]
}
export function assertProof(t: Task) {
  const proof = t.report?.proof ?? []
  if (!proof.some((p) => p.ok))
    fail('no successful native tool evidence in this assignment; return it to the owner')
  if (t.failedChecks?.length || proof.some((p) => p.command && !p.ok))
    fail('a recorded validation command still failed or did not finish; rerun that check')
  if (t.brief.mode === 'write') {
    if (t.report?.body.outcome === 'no-change') {
      if (t.lastChange) fail('no-change contradicts this assignment’s native write history')
    } else if (!t.lastChange || !t.lastCheck || t.lastCheck.seq <= t.lastChange.seq)
      fail(
        'a changed deliverable requires a native edit plus a subsequent read-back or successful foreground validation',
      )
  }
}
export async function verifyPr(ctx: any, t: Task, signal: AbortSignal) {
  const pr = t.report?.body.pr
  if (!pr) return
  const forge = ctx.get('forge')
  if (!forge || !t.brief.targetBase)
    fail('PR not verified: a configured Forge provider and brief.targetBase are required')
  const ref = forge.changeRequestFromUrl(pr.url)
  if (!ref) fail('PR not recognized by a configured Forge provider')
  const s = await forge.fetchChecks(ref, signal)
  if (
    !s ||
    !('headSha' in s) ||
    s.state !== 'open' ||
    s.draft ||
    s.headSha !== pr.head ||
    s.baseBranch !== pr.base ||
    s.baseBranch !== t.brief.targetBase
  )
    fail('PR lifecycle, head or target base does not match the brief')
  if (
    s.mergeability !== 'mergeable' ||
    s.checksRollup !== 'success' ||
    s.checksTruncated !== false ||
    !s.checks?.length ||
    s.checks.some((c: any) => c.state !== 'success')
  )
    fail('PR checks/conflicts are pending, incomplete or not green')
  if (
    s.unresolvedThreads !== 0 ||
    s.threadsTruncated !== false ||
    s.reviewersTruncated !== false ||
    !['none', 'approved'].includes(s.reviewDecision) ||
    !Array.isArray(s.reviewers) ||
    s.reviewers.some((r: any) => r.requested || r.verdict === 'changes-requested')
  )
    fail('required review or findings unresolved')
  if (
    s.reviewDecision === 'approved' &&
    !s.reviewers.some((r: any) => r.verdict === 'approved' && r.reviewedSha === s.headSha)
  )
    fail('no approval verified on the reported head')
  return s.headSha
}

export async function askOnRoot(
  ctx: any,
  root: any,
  key: string,
  id: string,
  question: string,
  signal: AbortSignal,
) {
  const ui = ctx.get('userQuestions')
  if (!ui) fail('native human questions unavailable; decision remains open')
  const response = await ui.ask({
    agent: root,
    signal,
    questions: [{ id, header: `Capy · ${key}`, question, options: [{ label: '继续' }, { label: '拒绝' }] }],
  })
  const answers = response?.answers
  if (!Array.isArray(answers) || answers.length !== 1 || answers[0].id !== id)
    fail('no correlated human reply; decision remains open')
  const a = answers[0],
    value = (a.custom || a.selected?.[0] || '').trim()
  if (!value) fail('question was skipped; decision remains open')
  return { value, declined: !a.custom && value === '拒绝' }
}
