import path from 'node:path'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { fail, type Brief, type Task } from './state.js'
import { overlaps } from './compat.js'

const normalize = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
function contained(root: string, candidate: string) {
  const rel = path.relative(normalize(root), normalize(candidate))
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}
function ambiguous(part: string) {
  return !part || /[. ]$|[:*?"<>|\x00-\x1f]/u.test(part) || /^\.git$/iu.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part) ||
    (process.platform === 'win32' && /~\d+(?:\.|$)/u.test(part))
}

/** Only an explicit, nonempty write_scopes list opts into shared checkout access. */
export function normalizeScopes(b: Brief) {
  if (b.write_scopes === undefined) return
  if (!b.write_scopes.length || b.mode !== 'write') fail('write_scopes requires write mode and at least one path')
  b.write_scopes = [...new Set(b.write_scopes.map(raw => {
    const scope = raw.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    if (scope.split('/').some(ambiguous)) fail(`invalid write scope: ${raw}`)
    return scope
  }))]
}

// Compare absolute component boundaries: roots can use different subdirectories of the same repo.
function scopeContains(t: Task, target: string) {
  return t.brief.write_scopes?.some(scope => contained(path.resolve(t.cwd, scope), target)) ?? false
}
export function scopeOverlaps(t: Task, target: string) {
  return t.brief.write_scopes?.some(s => overlaps(path.resolve(t.cwd, s).toLowerCase(), target.toLowerCase())) ?? false
}
export function conflicts(left: Task, right: Task) {
  if (!overlaps(left.checkout, right.checkout)) return false
  if (!left.brief.write_scopes || !right.brief.write_scopes) return true
  return left.brief.write_scopes.some(s => scopeOverlaps(right, path.resolve(left.cwd, s)))
}
export function isSubgrant(parent: Task, child: Task) {
  return parent.checkout === child.checkout && !!child.brief.write_scopes?.length &&
    child.brief.write_scopes.every(s => scopeContains(parent, path.resolve(child.cwd, s)))
}

/** A check in addition to (not a replacement for) the native executor's per-call sandbox. */
async function checkFile(root: string, cwd: string, file: unknown, task?: Task) {
  if (typeof file !== 'string' || !file.trim() || file.includes('\0')) fail('invalid native file target')
  const name = file as string
  if (
    process.platform === 'win32' &&
    (name.startsWith('\\\\') || name.replace(/^[A-Za-z]:[\\/]/, '').includes(':'))
  )
    fail('non-local file target')
  const target = path.resolve(cwd, name),
    rel = path.relative(root, target)
  const protectedPath = (p: string) => p.split(path.sep).some((x) => x.toLowerCase() === '.git')
  if (!rel || !contained(root, target) || protectedPath(rel))
    fail('write target is outside the assigned checkout or belongs to Git metadata')
  if (task?.brief.write_scopes && (rel.split(path.sep).some(ambiguous) || !scopeContains(task, target)))
    fail('file is outside the assigned write scopes or has an ambiguous path')
  // Check intermediate directories, including dangling links and nested repositories.
  let current = root
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part)
    let stat
    try {
      stat = await lstat(current)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') break
      throw e
    }
    if (stat.isSymbolicLink()) fail('use a direct checkout path, not a link or junction')
    const resolved = await realpath(current)
    if (!contained(root, resolved) || protectedPath(path.relative(root, resolved)))
      fail('resolved target leaves the checkout')
    if (task?.brief.write_scopes && (normalize(current) !== normalize(resolved) || (stat.isFile() && stat.nlink > 1)))
      fail('scoped writes require an unaliased file path')
    if (stat.isDirectory()) {
      try {
        await lstat(path.join(current, '.git'))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw e
      }
      fail('write target belongs to another checkout')
    }
  }
  return target
}
export async function exportArtifact(
  ctx: any,
  agent: any,
  task: Task,
  kind: 'report' | 'handoff',
  content: string,
  signal: AbortSignal,
) {
  if (!task.report) fail('no recorded report to export')
  const fs = ctx.get('fs'),
    policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
  if (!fs?.sandboxMode || !policy || !['workspace-write', 'danger-full-access'].includes(policy.mode))
    fail(
      'export needs a writable DSH filesystem with sandbox enforcement; the report remains available in status',
    )
  const cwd = await realpath(ctx.workingDirectory.get(agent.session)),
    short = createHash('sha256').update(task.childId).digest('hex').slice(0, 10)
  const relative = path.join(
    '.dsh',
    'capy',
    kind === 'handoff' ? 'handoffs' : 'reports',
    `${task.brief.key}-${short}-${task.report.seq}.md`,
  )
  await checkFile(cwd, cwd, relative)
  const target = await fs.resolve(relative, { cwd, signal })
  signal.throwIfAborted()
  // An existing export or a concurrently created file always wins; never replace it.
  await fs.writeText(target, content, { kind: 'createIfAbsent' }, signal, policy)
  return { kind, path: relative, sourceSession: task.childId, sourceSeq: task.report.seq }
}
export async function checkWrite(
  ctx: any,
  agent: any,
  task: Task,
  tool: string,
  args: any,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (
    args?.workdir !== undefined ||
    args?.cwd !== undefined ||
    args?.sandbox_permissions !== undefined ||
    args?.run_in_background === true
  )
    fail('execution overrides are not part of this assignment')
  const cwd = await realpath(ctx.workingDirectory.get(agent.session)),
    root = task.checkout
  if (normalize(cwd) !== normalize(task.cwd) || !contained(root, cwd))
    fail('working directory changed; dispatch in the intended checkout again')
  const targets: string[] = []
  if (tool === 'pwsh' || tool === 'bash') {
    if (task.brief.write_scopes) fail('shell requires an exclusive checkout; use file tools and read-back for scoped writes')
    const scope = agent.ctx ?? ctx,
      engine = scope.get('shell') ?? scope.get('bash'),
      policy = scope.get('sandboxPolicy')?.resolve({ session: agent.session })
    if (
      !engine?.sandboxMode ||
      !['read-only', 'workspace-write'].includes(policy?.mode) ||
      !policy?.workspaceRoot
    )
      fail('validation commands require a confined DSH shell; unrestricted commands are not enabled by Capy')
    if (!contained(root, await realpath(policy.workspaceRoot)))
      fail('native shell workspace exceeds this assignment')
    for (const extra of policy.additionalWritableRoots ?? [])
      if (!contained(root, await realpath(extra)))
        fail('native shell has additional write roots outside the assignment')
  } else if (tool === 'edit' || tool === 'write') {
    targets.push(await checkFile(root, cwd, args?.file_path, task))
  } else if (tool === 'apply_patch') {
    if (typeof args?.input !== 'string') fail('native patch input expected')
    // Check every header, including both ends of a rename, before any operation runs.
    for (const line of (args.input as string).split('\n')) {
      const header = /^\p{White_Space}*\*\*\* (?:Add File|Update File|Delete File|Move to): (.*)$/su.exec(line)
      if (!header) continue
      const file = header[1].replace(/\p{White_Space}+$/u, '')
      if (file.trim() !== file) fail('ambiguous patch file target')
      targets.push(await checkFile(root, cwd, file, task))
    }
    if (!targets.length) fail('patch has no declared file targets')
  } else {
    fail('unsupported mutating tool')
  }
  signal.throwIfAborted()
  return targets
}
