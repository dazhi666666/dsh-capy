import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry' // augments Session events with preset selection
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { validateJsonSchemaValue, type JsonSchemaNode, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { rolePrompt, type Role } from './personas.js'

export const name = 'capy-roles'
// Keep the guard alive (and deny access) even if the host service unloads.
export const inject = ['agents', 'tools', 'systemPrompt']

type Access = { role: Role | null; active: boolean; writable: boolean; scoped?: boolean; canDelegate: boolean; canManage?: boolean }
type Input = Record<string, unknown>
type Action = keyof typeof specs
type CommandAction = 'start' | 'status' | 'stop' | 'revisit' | 'resume' | 'export'
type Host = {
  access(agent: Agent): Access
  catalogAccess?(agent: Agent): Access
  ready?(agent: Agent): void | Promise<void>
  authorizeWrite?(agent: Agent, toolName: string, args: unknown, signal: AbortSignal): Promise<() => void>
  run(action: Action | CommandAction, agent: Agent, input: Input, signal: AbortSignal): unknown
}

declare module '@deepseek-ai/cordis' {
  interface Events { 'capy/access-changed'(): void }
}

const text = (description: string): JsonSchemaNode => ({ type: 'string', description })
const choice = (...values: string[]): JsonSchemaNode => ({ type: 'string', enum: values })
const list = (items: JsonSchemaNode, description: string): JsonSchemaNode => ({ type: 'array', items, description })
const obj = (properties: Record<string, JsonSchemaNode>, required: string[] = []) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false })
const key = text('Stable assignment key: a lowercase letter, then up to 30 lowercase letters, digits or hyphens; lead is reserved.')
const brief = obj({
  key, title: text('Short title for this one owner.'), goal: text('Outcome this owner must deliver.'),
  exclude: text('Explicitly out of scope.'), acceptance: list(text('Observable pass condition.'), 'At least one concrete acceptance check.'),
  mode: choice('read', 'write'), paths: list(text('Path or area.'), 'Advisory ownership boundaries, not a sandbox or a choice of checkout.'),
  write_scopes: list(text('Literal file or directory relative to the assigned working directory.'), 'Optional for write mode. Use nonempty, disjoint scopes to work concurrently with native file tools only (no shell). Omit for exclusive checkout with sandboxed validation. No globs or parent traversal.'),
  refs: list(text('Reference.'), 'Existing local files or other evidence to consult.'),
  canDelegate: { type: 'boolean', description: 'Request narrowly scoped child delegation; defaults to false and cannot exceed the parent grant.' },
  quick: { type: 'boolean', description: 'Captain only: use a non-delegating read-only Subagent for a small check instead of a Crew owner.' },
  dependsOn: list(key, 'Keys that must already be accepted before this assignment starts.'),
  model: text('Optional DSH model selection; otherwise inherit.'),
  targetBase: text('Expected target branch, fixed by the dispatcher before PR verification. A child report cannot set this baseline.'),
  worktree: text('Root Captain only: exact branch name of an existing DSH-projected worktree in this session. Never a path, cwd or request to create one.'),
}, ['key', 'title', 'goal', 'acceptance', 'mode'])

const specs = {
  dispatch: { description: 'Assign 1–10 bounded briefs to their owners. Captain assigns Crew by default. Only an authorized parent may subdivide work. Inspect both accepted and rejected entries.', parameters: obj({ briefs: list(brief, 'One brief per independent owner; reuse the same key for the same work.') }, ['briefs']) },
  status: { description: 'Inspect this actor’s visible assignments without waking anyone. Pass a key for the brief, evidence and review state.', parameters: obj({ key }) },
  notes: { description: 'Captain only. Read or replace notes for this root. Private captain notes are never sent to children. The crew agreement accompanies future dispatches and revisits, without granting access. Never store secrets.', parameters: obj({
    scope: choice('captain', 'crew'), note: text('Omit to read. Supply up to 6000 characters to replace, or an empty string to clear. Scope defaults to captain.'),
  }) },
  wait: { description: 'When only direct children are still working, wait for their completion or new input without polling. Does not consume the inbox. Timeout is not failure or approval.', parameters: obj({
    seconds: { type: 'integer', description: 'Wait 1–3600 seconds; default 120.' },
  }) },
  revisit: { description: 'Send a correction or new instruction to the original owner of an existing assignment. Does not answer a human decision or resume a stopped root.', parameters: obj({ key, text: text('Specific follow-up for the same owner.') }, ['key', 'text']) },
  report: { description: 'Report your own assignment. working continues the turn; final hands evidence back for review; needs_you names a real blocker. A successful final or needs_you ends this turn, not the task.', parameters: obj({
    state: choice('working', 'final', 'needs_you'), summary: text('Outcome or blocker; separate observations, checks and unverified claims.'),
    outcome: { type: 'string', enum: ['changed', 'no-change'], description: 'Write assignments normally require an observed edit followed by a read-back or successful foreground verification. Use no-change only with evidence that no modification was needed; do not manufacture an edit.' },
    artifacts: list(text('Artifact reference.'), 'Files or other durable evidence the reviewer can inspect.'),
    question: text('A concrete blocking question (required for needs_you). Do not supply the answer.'), audience: choice('parent', 'human'),
    pr: obj({ url: text('HTTPS URL of the existing PR.'), head: text('Exact checked head commit SHA.'), base: text('Observed base branch; checked against the brief’s targetBase.') }, ['url', 'head', 'base']),
  }, ['state', 'summary']) },
  review: { description: 'Review an owned handoff against its original acceptance conditions, native evidence and any required PR checks. Revise a specific gap or accept verified work.', parameters: obj({ key, verdict: choice('accept', 'revise'), note: text('Evidence for acceptance or the concrete change still needed.') }, ['key', 'verdict', 'note']) },
  decision: { description: 'Captain: present this assignment’s pending human question through the real DSH interaction channel. Only its key is input. Never predict, supply or substitute the answer.', parameters: obj({ key }, ['key']) },
  stop: { description: 'Stop a specific assignment and its descendants. Only its direct parent or Captain may do so. Stopping the entire root is a human /capy stop command, never a model tool call.', parameters: obj({ key }, ['key']) },
}

const reads = ['read', 'read_image', 'glob', 'grep']
const fileWrites = ['write', 'edit', 'apply_patch']
const writes = [...fileWrites, process.platform === 'win32' ? 'pwsh' : 'bash']
const managers = ['capy_revisit', 'capy_review', 'capy_stop', 'capy_wait']
const noAccess: Access = { role: null, active: false, writable: false, canDelegate: false }

function allowed(role: Role, access: Access): string[] {
  if (access.role !== role || access.active !== true) return []
  return [...(role === 'captain' ? [] : reads), 'capy_status',
    ...(role === 'captain' ? ['capy_decision', 'capy_notes'] : ['capy_report']),
    ...(role !== 'captain' && access.writable === true ? (access.scoped ? fileWrites : writes) : []),
    ...(access.canDelegate === true ? ['capy_dispatch'] : []),
    ...(role === 'captain' || access.canManage === true || access.canDelegate === true ? managers : []),
  ]
}

const usage = '/capy [start <task> | status [key] | stop [key] | revisit <key> <message> | export <key> [report|handoff] | resume]'
const validKey = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]{0,30}$/u.test(value) && value !== 'lead'
function parseCommand(raw: string): { action: CommandAction; input: Input; prompt?: string } {
  const [, action = 'status', rest = ''] = /^(\S+)(?:\s+([\s\S]+))?$/u.exec(raw.trim()) ?? []
  if (action === 'start' && rest) return { action, input: {}, prompt: rest }
  if (action === 'resume' && !rest) return { action, input: {} }
  if ((action === 'status' || action === 'stop') && (!rest || validKey(rest))) return { action, input: rest ? { key: rest } : {} }
  if (action === 'export') {
    const [key, kind = 'report', ...extra] = rest.split(/\s+/u)
    if (validKey(key) && (kind === 'report' || kind === 'handoff') && !extra.length) return { action, input: { key, kind } }
  }
  if (action === 'revisit') {
    const match = /^(\S+)\s+([\s\S]+)$/u.exec(rest)
    if (match && validKey(match[1])) return { action, input: { key: match[1], text: match[2] } }
  }
  throw new Error(usage)
}

export async function apply(ctx: Context, config: { role: Role }): Promise<void> {
  const role = config?.role
  const mount = scopeOf(ctx)
  if (mount === undefined || !['captain', 'crew', 'subagent'].includes(role)) throw new Error('Capy roles must be installed inside their named Agent preset.')
  const tools = ctx.tools
  const modern = typeof tools.setRoot === 'function'
  if (typeof tools.guard !== 'function' || typeof tools.restrict !== 'function' || (!modern && typeof Reflect.get(tools, 'setExecutor') !== 'function')) {
    throw new Error('Capy requires scoped DSH native tools, restrict and guard.')
  }
  const maximum = allowed(role, { role, active: true, writable: true, canDelegate: true })
  let disposed = false
  const owns = (agent: Agent | undefined): agent is Agent => !disposed && agent !== undefined && scopeParentOf(agent) === mount && ctx.agents.get(agent.id) === agent
  const host = () => ctx.get('capy') as Host | undefined
  const accessOf = (agent?: Agent): Access => owns(agent) ? host()?.access(agent) ?? noAccess : noAccess
  const catalogOf = (agent?: Agent): Access => {
    if (!owns(agent)) return noAccess
    const h = host()
    return h?.catalogAccess?.(agent) ?? h?.access(agent) ?? noAccess
  }
  const accessFor = (agent: Agent | undefined, toolName: string) => {
    const access = accessOf(agent)
    if (!allowed(role, access).includes(toolName)) throw new Error(`Capy: ${toolName} is not authorized for this live assignment.`)
    return access
  }

  // 0.2.3: query the real native registrations, filtering at lookup AND step capture.
  // No tool is copied or re-executed. A change between advertisement and dispatch
  // immediately withdraws the entry; a locally registered same-name override is not it.
  if (modern) {
    const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
    class RoleNative extends NativeToolRegistry {
      namesFor(scope?: object) {
        return scope === undefined || scope === mount ? maximum : allowed(role, catalogOf(scope as Agent))
      }
      entry(name: string, scope?: object) {
        const def = super.get(name, scope)
        return scope === undefined || scope === mount || def === super.get(name, mount) ? def : undefined
      }
      override get(name: string, scope?: object) { return this.namesFor(scope).includes(name) ? this.entry(name, scope) : undefined }
      override getAll(scope?: object) { return this.namesFor(scope).flatMap(name => this.entry(name, scope) ?? []) }
    }
    tools.setRoot(new RoleNative())
  }

  const deny = (exec: Readonly<ToolExecution>): string | undefined => {
    if (!allowed(role, accessOf(exec.agent)).includes(exec.name)) return `Capy: ${exec.name} is outside the current role or live grant.`
    if (!tools.get(exec.name, mount) || tools.get(exec.name, exec.agent) !== tools.get(exec.name, mount)) return 'Capy: tool is not the native or coordination entry of this preset.'
    if (writes.includes(exec.name)) {
      const args = exec.arguments as Input | null
      if (exec.environment || args?.cwd !== undefined || args?.workdir !== undefined || args?.sandbox_permissions !== undefined || args?.run_in_background === true) {
        return 'Capy: use the approved local checkout and standing DSH sandbox; do not override the directory, escalate, or request a background job.'
      }
    }
  }
  tools.guard(deny)
  // A batch may pause between pre-execute/approval and dispatch. Check the lease again.
  ctx.on('tools/execute', async (exec, next) => {
    const reason = deny(exec)
    if (reason) throw new Error(reason)
    if (writes.includes(exec.name)) {
      const h = host()
      if (!exec.agent || typeof h?.authorizeWrite !== 'function') throw new Error('Capy: checkout write authorization is unavailable.')
      exec.signal.throwIfAborted()
      const release = await h.authorizeWrite(exec.agent, exec.name, exec.arguments, exec.signal)
      try {
        exec.signal.throwIfAborted()
        accessFor(exec.agent, exec.name)
        return await next()
      } finally {
        release()
      }
    }
    return next()
  })

  for (const action of Object.keys(specs) as Action[]) {
    const name = `capy_${action}`
    if (!maximum.includes(name)) continue
    const { description, parameters } = specs[action]
    const tool: ToolDefinition = {
      name, description, parameters, environment: 'independent',
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const agent = exec.agent
        if (!agent) throw new Error('Capy requires a calling Agent.')
        const access = accessFor(agent, name)
        const errors = validateJsonSchemaValue(parameters, args, name)
        if (errors.length) throw new Error(errors.join('; '))
        const input = args as Input
        if (Object.hasOwn(input, 'key') && !validKey(input.key)) throw new Error('Capy requires a nonempty, valid assignment key.')
        if (action === 'dispatch') {
          const briefs = input.briefs as Input[]
          if (briefs.length < 1 || briefs.length > 10) throw new Error('Dispatch 1–10 briefs.')
          for (const brief of briefs) {
            if (role !== 'captain' && (brief.worktree !== undefined || (brief.mode === 'write' && !access.writable))) throw new Error('A child cannot change checkout or delegate write access it does not hold.')
            if (brief.quick && (role !== 'captain' || brief.mode !== 'read' || brief.canDelegate)) throw new Error('Quick checks are Captain-owned, read-only and non-delegating.')
          }
        }
        try {
          const result = await host()!.run(action, agent, input, exec.signal)
          if (action === 'report' && (input.state === 'final' || input.state === 'needs_you')) exec.concludeTurn()
          return result
        } finally {
          if (!['status', 'wait', 'notes'].includes(action)) ctx.emit('capy/access-changed')
        }
      },
    }
    tools.register(tool)
  }

  ctx.systemPrompt.section({
    name: 'capy:role', order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1, interpolate: false,
    retirement: 'The earlier Capy assignment and role instructions no longer apply.',
    text: ({ agent }) => {
      const access = catalogOf(agent)
      if (access.role !== role) return 'No authorized Capy assignment in this session. Choose Capy Captain in a root session; Crew and Subagent require a matching assignment.'
      if (!access.active) return 'Capy is inactive. Do not act on the assignment. Only the user can resume a stopped root with /capy resume.'
      return rolePrompt(role)
    },
  })

  const command = async ({ agent, rawInput, signal }: CommandInvocation): Promise<CommandResult> => {
    try {
      const { action, input, prompt } = parseCommand(rawInput)
      const access = accessOf(agent)
      if (role !== 'captain' || access.role !== role) throw new Error('This command requires the live root Captain.')
      if (!access.active && (action === 'start' || action === 'revisit')) throw new Error('Capy is inactive; a stopped root requires /capy resume.')
      signal.throwIfAborted()
      const value = await host()!.run(action, agent, input, signal)
      if (prompt !== undefined) {
        signal.throwIfAborted()
        const current = accessOf(agent)
        if (current.role !== 'captain' || !current.active) throw new Error('Capy no longer active: task was not delivered.')
        const message = createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } })
        if (agent.status === 'running') agent.steer(message)
        else agent.followup(message)
      }
      return { kind: 'success', text: JSON.stringify(value) }
    } catch (error) {
      return { kind: 'error', text: error instanceof Error ? error.message || error.name : String(error) }
    } finally { ctx.emit('capy/access-changed') }
  }

  type Binding = { names: string; unmask: () => void; uncommand?: () => void }
  const bindings = new Map<Agent, Binding>()
  const forget = (agent: Agent) => {
    const prev = bindings.get(agent)
    bindings.delete(agent)
    prev?.uncommand?.()
    prev?.unmask()
  }
  const refresh = (agent: Agent) => {
    if (!owns(agent)) { forget(agent); return }
    const access = accessOf(agent)
    // restrict() only accepts known INHERITED names. Probe the standing preset,
    // not the already masked Agent (which would make a later promotion impossible).
    const allow = (modern ? maximum : allowed(role, catalogOf(agent))).filter(n => tools.get(n, mount) !== undefined)
    let binding = bindings.get(agent)
    const names = allow.join(' ')
    if (binding?.names !== names) {
      const old = binding?.unmask
      const unmask = agent.ctx.tools.restrict({ allow }) // intersect before retiring the previous mask
      binding = { ...binding, names, unmask }
      bindings.set(agent, binding)
      old?.()
    }
    if (role === 'captain' && access.role === role) {
      binding.uncommand ??= agent.ctx.inject(['commands'], c => {
        c.commands.register({ name: 'capy', description: 'Manage this Capy Captain and its assignments.', input: { hint: usage.slice(6) }, handler: command })
      }).dispose
    } else if (binding.uncommand) { binding.uncommand(); delete binding.uncommand }
  }
  const refreshAll = () => {
    if (!disposed) for (const agent of ctx.agents.list()) if (scopeParentOf(agent) === mount || bindings.has(agent)) refresh(agent)
  }
  ctx.effect(() => () => { disposed = true; for (const agent of bindings.keys()) forget(agent) }, 'capy: agent masks and root commands')
  ctx.on('agent/created', ({ agent }) => { refresh(agent); return undefined })
  ctx.on('agent/disposed', ({ agent }) => { forget(agent) }, { global: true })
  // Selection is announced in the NEW scope. The old scope must release its
  // Agent-owned mask too. A creation-header preset cannot answer this question.
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'agent-preset/selected' && (modern || (event.type !== 'turn/start' && event.type !== 'step/end'))) return
    const agent = ctx.agents.get(session.id)
    if (agent && (bindings.has(agent) || scopeParentOf(agent) === mount)) refresh(agent)
  }, { global: true })
  // Both DSH versions capture the tool catalog before pre-step. catalogAccess
  // describes only a reserved child's ceiling; neither it nor ready grants execution.
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    if (role !== 'captain' && owns(agent) && agent.session.header.origin === 'subagent') {
      await host()?.ready?.(agent)
      signal.throwIfAborted()
    }
    return next()
  })
  ctx.on('capy/access-changed', refreshAll)
  let queued = false
  ctx.on('tools/change', () => {
    if (queued || disposed) return
    queued = true
    queueMicrotask(() => { queued = false; refreshAll() })
  })
  refreshAll()
  // Only the desktop executor consumes this private (YAML-isolated) service.
  // Losing the policy unloads its executor, whose selection then fails closed.
  if (!modern) ctx.provide('capyRoleGuard', true)
}
