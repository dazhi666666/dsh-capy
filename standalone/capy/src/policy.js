import path from 'node:path'

/** These settings are shared by a preset revision. The DSH tree capacity still applies. */
export function settings(input = {}) {
  const ranges = { maxDepth: [2, 1, 2], waitSeconds: [120, 1, 3600], evidenceLimit: [12, 1, 50] }
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(ranges, key)) throw new Error(`Capy 未知配置项 ${key}`)
  }
  const result = {}
  for (const [key, [fallback, low, high]] of Object.entries(ranges)) {
    const value = input[key] === undefined ? fallback : input[key]
    if (!Number.isSafeInteger(value) || value < low || value > high) {
      throw new Error(`Capy ${key} 必须是 ${low} 到 ${high} 的整数`)
    }
    result[key] = value
  }
  return Object.freeze(result)
}

export function requireThat(ok, reason) {
  if (!ok) throw new Error(reason)
}

export function text(value, field, max = 4000) {
  requireThat(typeof value === 'string' && value.trim() && value.length <= max,
    `${field} 需要非空文本，最长 ${max} 字符`)
  return value.trim()
}

export function strings(value, field, maxItems = 40, length = 512) {
  requireThat(Array.isArray(value) && value.length <= maxItems, `${field} 需要数组，最多 ${maxItems} 项`)
  return [...new Set(value.map(item => text(item, field, length)))]
}

/** DSH Team stores path prefixes. Avoid globs, parent traversal and ambiguous Windows paths. */
export function scopesOf(value) {
  return strings(value, 'write_scopes').map(raw => {
    const scope = raw.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    requireThat(!/[:*?"<>|\x00-\x1f]/u.test(scope) && scope.split('/').every(part =>
      part !== '' && !/[. ]$/u.test(part) && !/^\.git$/iu.test(part)),
    `无效写入范围 ${raw}，请填写工作区相对路径`)
    return scope
  })
}

export function contains(scope, target, insensitive = process.platform === 'win32') {
  const prefix = insensitive ? scope.toLowerCase() : scope
  const file = insensitive ? target.toLowerCase() : target
  return file === prefix || file.startsWith(prefix + '/')
}

export function overlaps(left, right) {
  return left.some(a => right.some(b => contains(a, b, true) || contains(b, a, true)))
}

/** The first line belongs to the plugin. The rest remains human readable in DSH's task drawer. */
export function assignment(task) {
  const match = /^\[Capy\/1 (crew|check|part) (lead|crew-[1-9]\d*)\]\n/u.exec(task.description)
  if (!match || !/^task-[1-9]\d*$/u.test(task.id)) return undefined
  const [, kind, parent] = match
  if ((kind === 'part') !== (parent !== 'lead')) return undefined
  const name = `${kind}-${task.id.slice(5)}`
  return { kind, parent, name, path: parent === 'lead' ? name : `${parent}/${name}` }
}

export function children(tasks, parent) {
  return tasks.filter(task => assignment(task)?.parent === parent)
}

/** Derive authority from the live DSH tree and saved task, never from model-supplied identity. */
export function identity(ctx, agent) {
  const { self, parent } = ctx.subagents.namesOf(agent)
  const { header } = agent.session
  if (parent === undefined && header.origin !== 'subagent' && ctx.subagents.rootOf(agent) === agent) {
    return { role: 'Captain', self, depth: 0 }
  }
  const match = /^(?:crew-\d+\/)?(?:crew|part|check)-([1-9]\d*)$/u.exec(self)
  requireThat(match && header.origin === 'subagent', '当前会话不属于 Capy 分派树')
  const task = ctx.agentTeams.getTask(agent, `task-${match[1]}`)
  const assigned = assignment(task)
  requireThat(assigned?.path === self && assigned.parent === parent, '分派记录与 DSH 会话归属不符')
  const role = assigned.kind === 'crew' ? 'Crew' : 'Subagent'
  return { role, self, parent, task, depth: header.delegationDepth, kind: assigned.kind }
}

export function owns(agent, member) {
  if (member.role === 'Captain') return true
  const owner = member.kind === 'part' ? agent.session.header.parentSession : agent.id
  return member.task.status === 'in_progress' && member.task.ownerId === owner
}

export function canDelegate(member, config) {
  return member.role !== 'Subagent' && member.depth < config.maxDepth
}

export function visibleTools(member, config) {
  const tools = new Set(['capy_board'])
  if (canDelegate(member, config)) {
    for (const name of ['capy_dispatch', 'capy_control', 'capy_inspect', 'capy_wait']) tools.add(name)
  }
  if (member.role === 'Captain') {
    for (const name of ['capy_notes', 'present', 'ask_user_question', 'exit_plan_mode', 'skill']) tools.add(name)
  } else {
    for (const name of ['capy_report', 'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'skill']) tools.add(name)
    if (member.task.writeScopes.length > 0) {
      for (const name of ['edit', 'write', 'bash', 'pwsh', 'job_list', 'job_output', 'job_kill']) tools.add(name)
    }
  }
  return tools
}

export function planActive(ctx, agent) {
  const plan = ctx.get('planMode')
  if (!plan) return false
  const root = ctx.subagents.rootOf(agent)
  return [root, agent].some(target => {
    const state = plan.get(target)
    return state.active || state.pending === true
  })
}

/** A tool guard supplements the DSH sandbox. Shell effects and symlinks are not file locks. */
export function denial(ctx, config, exec) {
  const { agent, name } = exec
  if (!agent) return 'Capy 需要活动的 DSH 会话'
  const member = identity(ctx, agent)
  if (!visibleTools(member, config).has(name)) return `${member.role} 无权调用 ${name}`
  if (member.task && !owns(agent, member)) return '任务未分配给当前会话，或已经结束'
  if (['edit', 'write', 'bash', 'pwsh', 'job_kill'].includes(name) && planActive(ctx, agent)) {
    return '计划模式禁止写入和命令执行'
  }
  if (name !== 'write' && name !== 'edit') return undefined
  const file = exec.arguments?.file_path
  if (typeof file !== 'string') return '缺少 file_path'
  const root = ctx.workingDirectory.get(ctx.subagents.rootOf(agent).session)
  const cwd = ctx.workingDirectory.get(agent.session)
  const relative = path.relative(root, path.resolve(cwd, file)).split(path.sep).join('/')
  if (!member.task.writeScopes.some(scope => contains(scope, relative))) {
    return `文件超出 ${member.task.id} 的写入范围`
  }
  const outstanding = children(ctx.agentTeams.listTasks(agent), member.self)
    .find(task => task.status === 'in_progress' && task.writeScopes.some(scope => contains(scope, relative)))
  if (outstanding) return `该文件已交给 ${outstanding.id}，请先验收对应子任务`
}
