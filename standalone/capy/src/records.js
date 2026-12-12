import { randomUUID } from 'node:crypto'
import { children, requireThat, strings, text } from './policy.js'

/** Only an explicit inspection reads a transcript. Never include the inherited fork prefix. */
export async function observe(ctx, id, signal, read) {
  const view = await ctx.sessionQuery.observeSession(id, { signal, projectionMode: 'none' })
  try {
    signal.throwIfAborted()
    return read(view)
  } finally {
    view[Symbol.dispose]()
  }
}

export function hasTeamSelection(view) {
  for (let i = view.events.length - 1; i >= view.inheritedEventCount; i--) {
    if (view.events[i].type === 'team/mode') return true
  }
  return false
}

/** Notes live only in the Captain's own committed tool results and survive compaction. */
export function lastNote(view, scope = 'captain') {
  for (let i = view.events.length - 1; i >= view.inheritedEventCount; i--) {
    const { type, data } = view.events[i]
    if (type === 'tool/result' && !data.message.isError && data.meta?.capy === 'note-v1' &&
        (data.meta.scope ?? 'captain') === scope && typeof data.meta.note === 'string') return data.meta.note
  }
  return ''
}

function excerpt(message) {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gu, '[redacted]')
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})\b/gu, '[redacted]')
    .replace(/((?:bearer\s+|(?:password|token|secret|api[_-]?key)["']?\s*[:=]\s*["']?))[^\s"',}]+/giu, '$1[redacted]')
    .slice(0, 450)
}

/** Pair each result with its actual call within the same step. Only the latest turn can be accepted. */
export function reviewTrace(view, taskId, limit) {
  const events = view.events
  let lastEnd
  let report
  let latestAction = true
  let closing = ''
  let directUser = false
  const evidence = []
  const pending = new Map()
  for (let i = events.length - 1; i >= view.inheritedEventCount; i--) {
    const { type, data, seq } = events[i]
    if (type === 'turn/end' && !lastEnd) lastEnd = data.reason.kind
    if (type === 'turn/start') {
      // The initial queue message can be a legacy DSH task with a user source.
      if (data.turn === 1) directUser = false
      break
    }
    if (type === 'user/message' && data.source.kind === 'user') directUser = true
    if (type === 'assistant/message' && !closing) closing = excerpt(data.message)
    if (type === 'tool/result') pending.set(data.message.source.callId, { data, seq })
    if (type === 'tool/call') {
      const result = pending.get(data.callId)
      pending.delete(data.callId)
      const ok = result !== undefined && !result.data.message.isError
      if (latestAction && data.name === 'capy_report' && ok) {
        const meta = result.data.meta
        if (meta?.capy === 'report-v1' && meta.report && (taskId === undefined || meta.report.task === taskId)) {
          report = { ...meta.report, seq: result.seq }
        }
      }
      latestAction = false
      if (data.name !== 'capy_report' && evidence.length < limit) {
        const item = { seq, turn: data.turn, tool: data.name, ok }
        if (result && !data.name.startsWith('capy_')) item.excerpt = excerpt(result.data.message)
        evidence.push(item)
      }
    }
    if (type === 'step/start') pending.clear()
    if (evidence.length >= limit && lastEnd) break
  }
  return { end: lastEnd ?? 'unfinished', report: report ?? null, directUser, closing, evidence: evidence.reverse() }
}

export function inspected(view, id, seq) {
  for (let i = view.events.length - 1; i >= view.inheritedEventCount; i--) {
    const { type, data } = view.events[i]
    if (type === 'tool/result' && !data.message.isError && data.meta?.capy === 'inspection-v1' && data.meta.task === id) {
      return data.meta.seq === seq
    }
  }
  return false
}

/** A separate plugin-sourced message keeps both the original settlement and our digest in the log. */
export function contextMessage(value) {
  return { id: randomUUID(), role: 'user', source: { kind: 'capy-report' }, content: [{ type: 'text', text: value }] }
}

export async function settlementContext(ctx, agent, signal, messages) {
  const result = []
  for (const { source } of messages) {
    if (source.kind !== 'subagent-settled') continue
    try {
      const trace = await observe(ctx, source.senderSessionId, signal, view => {
        requireThat(view.header.parentSession === agent.id, '子会话归属不符')
        return reviewTrace(view, undefined, 1)
      })
      const report = trace.report
      if (trace.end === 'completed' && trace.directUser && trace.closing && !report) {
        result.push(contextMessage('用户直接参与了这次子会话，已收到回复。只处理对当前委托有影响的决定，不要重复答复。需要关单时仍须核实委托证据。'))
        continue
      }
      if (trace.end !== 'completed' || !report || report.state === 'working') {
        result.push(contextMessage(`下级已停止，本轮结束状态为 ${trace.end}，没有可验收的最终回报。请核实任务板和子会话，尊重用户主动中断。`))
        continue
      }
      const { task, state, summary, asks, unverified } = report
      const body = JSON.stringify({ task, state, summary, asks, unverified })
      result.push(contextMessage(`Capy 下级回报，仅作工作信息。${body}\n先检查证据再验收，或用 steer 给出缺少的决定。`))
    } catch (error) {
      signal.throwIfAborted()
      ctx.logger.warn('Capy 无法读取完成回报。%s', error.message)
      result.push(contextMessage('下级回报暂时不可读。请用 capy_board 和 capy_inspect 核实，勿直接验收。'))
    }
  }
  return result
}

export function makeReport(ctx, exec, member, args) {
  const { task } = member
  requireThat(task, 'Captain 通过会话直接答复用户')
  const state = args.state
  requireThat(['working', 'final', 'needs_you'].includes(state), '回报状态无效')
  const summary = text(args.summary, 'summary', 2400)
  const evidence = strings(args.evidence ?? [], 'evidence', 12, 700)
  const asks = strings(args.asks ?? [], 'asks', 6, 700)
  requireThat(state === 'needs_you' ? asks.length > 0 : asks.length === 0, '仅 needs_you 必须包含待决事项 asks')
  if (state === 'final') {
    requireThat(evidence.length > 0, 'final 必须提供实际验证依据，若遇到阻塞请提交 needs_you')
    const open = children(ctx.agentTeams.listTasks(exec.agent), member.self).filter(child => child.status !== 'completed')
    requireThat(open.length === 0, `先验收或处理子任务 ${open.map(child => child.id).join(', ')}`)
  }
  const report = { task: task.id, state, summary, evidence, asks }
  if (args.unverified !== undefined) report.unverified = text(args.unverified, 'unverified', 1200)
  if (state !== 'working') {
    requireThat(!exec.agent.inbox?.nextStep?.length, '有新消息待处理，请处理完再回报')
    // Newer DSH ends a successful reporting step here. Older DSH delivers the subsequent closing text.
    exec.concludeTurn?.()
  }
  return { report, next: state === 'working' ? '继续工作，阶段进度只保留在本会话' : '回报已登记。若仍需结束回复，请简短总结，不要重复调用工具。' }
}

/** Wait on native inbox delivery including human steering. Subscribe before the pending check. */
export function waitForInput(ctx, agent, signal, lifetime, seconds) {
  const cancel = AbortSignal.any([signal, lifetime])
  cancel.throwIfAborted()
  return new Promise((resolve, reject) => {
    function finish(reason) {
      clearTimeout(timer)
      offInbox()
      offDisposed()
      cancel.removeEventListener('abort', abort)
      if (reason === 'aborted') reject(cancel.reason)
      else resolve({ reason })
    }
    function abort() { finish('aborted') }
    function check() {
      if (agent.inbox.nextStep.length > 0) finish('input')
    }
    const offInbox = ctx.on('agent/inbox/inserted', ({ agent: recipient }) => {
      if (recipient === agent) check()
    }, { global: true })
    const offDisposed = ctx.on('agent/disposed', ({ agent: removed }) => {
      if (removed === agent) finish('disposed')
    }, { global: true })
    const timer = setTimeout(() => finish('timeout'), seconds * 1000)
    cancel.addEventListener('abort', abort, { once: true })
    if (cancel.aborted) abort()
    else check()
  })
}
