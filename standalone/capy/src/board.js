import { assignment, canDelegate, children, contains, overlaps, planActive, requireThat, scopesOf, strings, text } from './policy.js'
import { brief } from './prompts.js'
import { inspected, lastNote, observe, reviewTrace } from './records.js'

async function withRules(ctx, exec, message) {
  const root = ctx.subagents.rootOf(exec.agent)
  const rules = await observe(ctx, root.id, exec.signal, view => lastNote(view, 'crew'))
  return [{ type: 'text', text: `${message}\n\n本次团队约定（替换此前约定，不授予额外权限）\n${rules || '无'}` }]
}

export function ticket(task) {
  const assigned = assignment(task)
  return {
    id: task.id, title: task.subject, status: task.status, revision: task.revision,
    ready: task.ready, blockedBy: task.blockedBy, writeScopes: task.writeScopes,
    worker: assigned?.path ?? null, owner: task.ownerName ?? task.ownerId ?? null,
  }
}

function taskFor(ctx, agent, member, id, cleanup = false) {
  const task = ctx.agentTeams.getTask(agent, text(id, 'task', 50))
  const assigned = assignment(task)
  const isLeadCleanup = cleanup && member.role === 'Captain'
  requireThat(assigned && (assigned.parent === member.self || isLeadCleanup) && task.status !== 'deleted', '只能操作自己直接分派的任务')
  return task
}

function entryFor(roster, task) {
  const name = assignment(task).name
  return roster.find(row => row.depth === 1 && row.path === name)
}

function mayWrite(ctx, agent, scopes) {
  if (scopes.length) requireThat(!planActive(ctx, agent), '计划模式只允许只读任务')
}

function checkOverlap(tasks, member, scopes, roster, except) {
  const conflict = children(tasks, member.self).find(task => task.id !== except &&
    (task.status === 'in_progress' || (task.status === 'pending' && entryFor(roster, task))) &&
    overlaps(scopes, task.writeScopes))
  requireThat(!conflict, `与 ${conflict?.id} 的写入范围重叠，请合并委托或设置依赖`)
}

function ownedPath(task, member) {
  if (!member.task) return
  requireThat(task.writeScopes.every(scope => member.task.writeScopes.some(base => contains(base, scope))),
    '子任务的写入范围必须包含在自己的委托内')
}

/** The Crew remains the accountable Team owner for parts it delegates. Only a Lead can reassign. */
async function launch(ctx, config, exec, member, task, roster) {
  const { agent, signal } = exec
  const assigned = assignment(task)
  requireThat(task.status === 'pending' && task.ready, '任务已有负责人或依赖尚未完成')
  requireThat(!entryFor(roster, task), '该任务已有会话，请通过 steer 继续')
  mayWrite(ctx, agent, task.writeScopes)
  ownedPath(task, member)
  checkOverlap(ctx.agentTeams.listTasks(agent), member, task.writeScopes, roster, task.id)
  if (assigned.kind === 'part') {
    task = await ctx.agentTeams.updateTask(agent, { taskId: task.id, expectedRevision: task.revision, action: 'claim' }, signal)
  }
  try {
    const started = await ctx.subagents.startActivation({
      provider: 'spawn', parent: agent, name: assigned.name, label: `${task.id} · ${task.subject}`,
      prompt: await withRules(ctx, exec, brief(task, assigned, config)),
      signal, delivery: 'parent', maxDepth: config.maxDepth,
    })
    return { task: task.id, worker: started.name, started: true }
  } catch (error) {
    if (assigned.kind === 'part') {
      // Publication failed. Release the reservation even if the initiating call was cancelled.
      await ctx.agentTeams.updateTask(agent, { taskId: task.id, expectedRevision: task.revision, action: 'release' })
    }
    throw new Error(`${task.id} 未启动，可在排除故障后用 start 重试。${error.message}`, { cause: error })
  }
}

/** Admit the first worker step only after DSH commits its Team ownership. */
export async function claim(ctx, agent, member, signal) {
  const task = member.task
  if (!task || member.kind === 'part' || task.status !== 'pending') return
  await ctx.agentTeams.updateTask(agent, { taskId: task.id, expectedRevision: task.revision, action: 'claim' }, signal)
}

export async function dispatch(ctx, config, exec, member, args) {
  const { agent, signal } = exec
  requireThat(canDelegate(member, config), '本角色不能继续委派')
  const subject = text(args.title, 'title', 180)
  const instruction = text(args.brief, 'brief', 6500)
  const acceptance = text(args.acceptance, 'acceptance', 2400)
  const writeScopes = scopesOf(args.write_scopes)
  const blockedBy = strings(args.blocked_by ?? [], 'blocked_by')
  const kind = member.role === 'Crew' ? 'part' : args.kind ?? 'crew'
  requireThat(kind !== 'check' || !writeScopes.length, '快速核查只允许只读')
  requireThat(member.role !== 'Crew' || args.kind === undefined, 'Crew 的下级自动是 Subagent，无需指定 kind')
  mayWrite(ctx, agent, writeScopes)
  ownedPath({ writeScopes }, member)
  for (const id of blockedBy) taskFor(ctx, agent, member, id)
  const roster = await ctx.subagents.listDescendants(agent.id, signal)
  const ready = blockedBy.every(id => ctx.agentTeams.getTask(agent, id).status === 'completed')
  if (ready && !args.hold) checkOverlap(ctx.agentTeams.listTasks(agent), member, writeScopes, roster)
  const task = await ctx.agentTeams.createTask(agent, {
    subject, description: `[Capy/1 ${kind} ${member.self}]\n${instruction}\n\n验收条件\n${acceptance}`,
    writeScopes, blockedBy,
  }, signal)
  if (args.hold || !task.ready) return { started: false, task: ticket(task), next: '依赖完成后用 start 启动' }
  return launch(ctx, config, exec, member, task, roster)
}

export async function board(ctx, exec, member, args) {
  const { agent, signal } = exec
  if (!ctx.agentTeams.isEnabled(agent)) return { enabled: false, next: '请在 DSH 根会话开启智能体团队' }
  const tasks = ctx.agentTeams.listTasks(agent)
  const roster = await ctx.subagents.listDescendants(agent.id, signal)
  const rows = tasks.filter(task => {
    const binding = assignment(task)
    if (!binding) return false
    if (args.task && task.id !== args.task) return false
    if (!args.task && !args.completed && task.status === 'completed') return false
    return member.role === 'Captain' || task.id === member.task.id || binding.parent === member.self
  })
  const offset = args.offset ?? 0
  requireThat(Number.isSafeInteger(offset) && offset >= 0, 'offset 必须是非负整数')
  return {
    enabled: true, self: member.self, total: rows.length,
    tasks: rows.slice(offset, offset + 50).map(task => {
      const row = ticket(task)
      const found = roster.find(entry => member.role === 'Captain' ? entry.path === row.worker :
        entry.path === assignment(task).name && entry.depth === 1)
      if (found) row.activity = found.kind === 'diagnostic' ? found.reason : found.activity
      if (args.task) row.description = task.description
      return row
    }),
  }
}

async function inspectChild(ctx, config, exec, task, entry) {
  requireThat(entry?.mode === 'continuable', '尚无可读取的子会话，请核对任务板')
  const trace = await observe(ctx, entry.id, exec.signal, view => {
    requireThat(view.header.parentSession === exec.agent.id, '会话父级不匹配')
    return reviewTrace(view, task.id, config.evidenceLimit)
  })
  return { task: ticket(task), description: task.description, activity: entry.activity, ...trace }
}

export async function inspect(ctx, config, exec, member, args) {
  const task = taskFor(ctx, exec.agent, member, args.task)
  const roster = await ctx.subagents.listDescendants(exec.agent.id, exec.signal)
  return inspectChild(ctx, config, exec, task, entryFor(roster, task))
}

export async function control(ctx, config, exec, member, args) {
  const { agent, signal } = exec
  const { action } = args
  const task = taskFor(ctx, agent, member, args.task, action === 'drop')
  requireThat(task.status !== 'completed', '任务已验收归档，请为新范围创建新任务')
  const roster = await ctx.subagents.listDescendants(agent.id, signal)
  const entry = entryFor(roster, task)
  if (action === 'start') return launch(ctx, config, exec, member, task, roster)
  const assigned = assignment(task)
  const branchPath = member.role === 'Captain' ? assigned.path : assigned.name
  const branch = roster.filter(row => row.path === branchPath || row.path?.startsWith(branchPath + '/'))
  if (action === 'stop') {
    requireThat(entry, '任务尚无会话')
    const stopped = []
    for (const row of branch.reverse()) {
      if (row.kind === 'child' && row.activity === 'running') {
        ctx.subagents.interrupt(row.id, { kind: 'ancestor', agent })
        stopped.push(row.path)
      }
    }
    return { interrupted: stopped, next: '中断为异步请求，任务保留。核实停止后用 steer 续接或 drop 放弃。' }
  }
  const message = text(args.message, 'message', 1600)
  if (action === 'steer') {
    requireThat(entry?.mode === 'continuable', '任务没有可续接的会话')
    mayWrite(ctx, agent, task.writeScopes)
    const messageId = await ctx.subagents.sendMessage(agent, entry.id, await withRules(ctx, exec, message), { signal })
    return { task: task.id, delivered: messageId }
  }
  requireThat(branch.every(row => row.kind === 'child' && row.activity === 'inactive'), '分支仍在运行或无法确认状态')
  const open = children(ctx.agentTeams.listTasks(agent), assigned.path).filter(t => t.status !== 'completed')
  requireThat(!open.length, '要先处理该分支尚未验收的子任务')
  if (action === 'drop') {
    requireThat(member.role === 'Captain' || task.ownerId === agent.id,
      'DSH 只有 Captain 能撤销无负责人的待办，请用 needs_you 报告待撤销编号')
    const deleted = await ctx.agentTeams.updateTask(agent, {
      taskId: task.id, expectedRevision: task.revision, action: 'delete',
    }, signal)
    return { task: deleted.id, dropped: true, reason: message }
  }
  requireThat(action === 'accept' && task.status === 'in_progress', '只能验收进行中的任务')
  const trace = await inspectChild(ctx, config, exec, task, entry)
  requireThat(trace.end === 'completed' && trace.report?.state === 'final' && trace.report.seq === args.report_seq,
    '没有匹配的最新 final 回报，请先检查实际证据，缺失时用 steer 退回补充')
  requireThat(trace.evidence.some(item => item.ok && (!item.tool.startsWith('capy_') || item.tool === 'capy_inspect')),
    '该会话没有成功的实际工具记录，请先退回核查')
  requireThat(task.ownerId === (assigned.kind === 'part' ? agent.id : entry.id), '任务负责人已经变更')
  requireThat(await observe(ctx, agent.id, signal, view => inspected(view, task.id, args.report_seq)),
    '请先通过 capy_inspect 查阅本次回报和实际工具记录')
  const completed = await ctx.agentTeams.updateTask(agent, {
    taskId: task.id, expectedRevision: task.revision, action: 'complete',
  }, signal)
  return { task: ticket(completed), accepted: args.report_seq, review: message }
}
