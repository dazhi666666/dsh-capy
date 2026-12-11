import path from 'node:path'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { fail, type Task } from './state.js'

const normalize = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
function contained(root: string, candidate: string) {
  const rel = path.relative(normalize(root), normalize(candidate))
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}
/** A check in addition to (not a replacement for) the native executor's per-call sandbox. */
async function checkFile(root: string, cwd: string, file: unknown) {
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
  if (tool === 'pwsh' || tool === 'bash') {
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
    await checkFile(root, cwd, args?.file_path)
  } else if (tool === 'apply_patch') {
    if (typeof args?.input !== 'string') fail('native patch input expected')
    const files = Array.from(
      (args.input as string).matchAll(
        /^\s*\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(\S[^\r\n]*)$/gm,
      ),
      (m) => m[1].trim(),
    )
    if (!files.length) fail('patch has no declared file targets')
    for (const file of files) await checkFile(root, cwd, file)
  } else {
    fail('unsupported mutating tool')
  }
  signal.throwIfAborted()
}
