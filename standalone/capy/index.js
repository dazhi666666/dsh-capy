/** Capy preset plugin. All behavior is scoped to the selected preset revision. */
import { claim } from './src/board.js'
import { denial, identity, settings, visibleTools } from './src/policy.js'
import { prompt } from './src/prompts.js'
import { contextMessage, hasTeamSelection, observe, settlementContext } from './src/records.js'
import { definitions } from './src/tools.js'

export const inject = ['agents', 'agentTeams', 'sessionQuery', 'subagents', 'systemPrompt', 'tools', 'workingDirectory', 'planMode']

export function apply(ctx, input) {
  const config = settings(input)
  const lifetime = new AbortController()
  const tools = definitions(ctx, config, lifetime.signal)
  for (const tool of tools) ctx.effect(() => ctx.tools.register(tool))
  const masks = new Map()
  const initialized = new WeakSet()
  const turns = new WeakMap()
  const belongs = agent => ctx.tools.get('capy_board', agent)?.execute === tools[0].execute

  // The model request captures its tool set before pre-step. At turn start a cold child
  // already has a live DSH identity, and a blank root has finished any preset switch.
  ctx.on('session/event', (session, event) => {
    const turn = turns.get(session)
    if (turn && event.type === 'tool/result' && !event.data.message.isError) {
      const meta = event.data.meta
      turn.reported = meta?.capy === 'report-v1' && ['final', 'needs_you'].includes(meta.report?.state)
    }
    if (event.type !== 'turn/start') return
    const agent = ctx.agents.get(session.id)
    if (!agent || agent.session !== session || !belongs(agent)) return
    turns.set(session, { reported: false, reminded: false, human: false })
    masks.get(agent)?.()
    masks.delete(agent)
    let names
    try {
      names = visibleTools(identity(ctx, agent), config)
    } catch (error) {
      ctx.logger.warn('Capy 无法确定会话身份，已限制工具。%s', error.message)
      names = new Set(['capy_board'])
    }
    const allow = [...names].filter(name => ctx.tools.get(name, agent) !== undefined)
    const dispose = agent.ctx.tools.restrict({ allow })
    masks.set(agent, dispose)
  }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    const dispose = masks.get(agent)
    masks.delete(agent)
    dispose?.()
  }, { global: true })
  ctx.effect(() => () => {
    lifetime.abort(new Error('Capy 预设已卸载'))
    for (const dispose of masks.values()) dispose()
    masks.clear()
  })

  ctx.effect(() => ctx.tools.guard(exec => {
    if (!exec.agent || !belongs(exec.agent)) return undefined
    try {
      return denial(ctx, config, exec)
    } catch (error) {
      return `Capy 拒绝调用。${error.message}`
    }
  }))

  ctx.on('agent/pre-step', async ({ agent, signal, turn: turnNumber, step }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || !belongs(agent)) return decision
    if (!initialized.has(agent)) {
      if (agent.session.header.origin !== 'subagent') {
        // A deliberate Team-off selection survives restart. Only an unset Capy root defaults on.
        if (!ctx.agentTeams.isEnabled(agent) && !await observe(ctx, agent.id, signal, hasTeamSelection)) {
          await ctx.agentTeams.setEnabled(agent, true, signal)
        }
      } else {
        await claim(ctx, agent, identity(ctx, agent), signal)
      }
      initialized.add(agent)
    }
    const turn = turns.get(agent.session)
    // Desktop rc.5 labels a fresh child's first queued brief as user input. Later human messages stay distinct.
    const initial = agent.session.header.origin === 'subagent' && turnNumber === 1 && step === 1
    if (turn && decision.messages.some((message, i) => message.source.kind === 'user' && !(initial && i === 0))) {
      turn.human = true
    }
    const reports = await settlementContext(ctx, agent, signal, decision.messages)
    return reports.length ? { ...decision, messages: [...decision.messages, ...reports] } : decision
  })

  // A single extra step recovers a missing report, without looping on a refusal or a user reply.
  ctx.on('agent/turn-stopping', ({ agent }) => {
    const turn = turns.get(agent.session)
    if (!turn || turn.human || turn.reminded || turn.reported || agent.session.header.origin !== 'subagent') return
    if (!ctx.agentTeams.isEnabled(agent)) return
    turn.reminded = true
    agent.inject(contextMessage('上级仍在等待本轮回报。请用 capy_report 提交有验证依据的 final，或用 needs_you 列出阻塞和建议。'))
  })

  // Replace the inherited generic Team instructions, which refer to tools this preset hides.
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'team:policy', order: ctx.systemPrompt.getSectionOrder('TEAM_POLICY'), interpolate: false,
    text: ({ agent }) => {
      if (!agent) return ''
      try {
        return prompt(identity(ctx, agent), config)
      } catch (error) {
        return `Capy 会话身份不可用。停止执行并报告限制。${error.message}`
      }
    },
  }))
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'capy:assignment', order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    interpolate: false, required: true,
    text: ({ agent }) => {
      if (!agent) return ''
      try {
        const member = identity(ctx, agent)
        if (member.task) {
          return `Capy ${member.self}，上级 ${member.parent}，当前任务 ${member.task.id}。写入范围 ${JSON.stringify(member.task.writeScopes)}。`
        }
        if (!ctx.agentTeams.isEnabled(agent)) return initialized.has(agent) ? '团队功能已关闭，委派需要用户在根会话重新开启。' : ''
        const outstanding = ctx.agentTeams.listTasks(agent).filter(task => task.status !== 'completed')
        if (!outstanding.length) return ''
        return `Capy 未结工作 ${outstanding.slice(0, 24).map(t => `${t.id} ${t.status}`).join(', ')}。收到下级完成通知时，先用 capy_inspect 获取报告和证据，即使通知没有正文。`
      } catch (error) {
        return `Capy 无法读取当前分工。${error.message}`
      }
    },
  }))
}
