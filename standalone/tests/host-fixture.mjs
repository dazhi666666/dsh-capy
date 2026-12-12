/** Local deterministic LLM for DSH integration tests only. Never installed in a real profile. */
import assert from 'node:assert/strict'

export const inject = ['llm', 'agents', 'agentPresets', 'subagents', 'agentTeams']

function* stream(block) {
  yield { type: 'block-start', index: 0, blockType: block.type }
  if (block.type === 'text') yield { type: 'text-delta', index: 0, text: block.text }
  else yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
  yield { type: 'block-end', index: 0, block }
  yield { type: 'finish', reason: { kind: block.type === 'text' ? 'stop' : 'tool-calls' } }
}

export function apply(ctx) {
  const counters = new Map()
  let total = 0
  let blockerSeq
  let checkId
  let checkResumed = false
  const expectedErrors = new Map([[12, 'final'], [15, 'final'], [21, '重叠'], [23, '依赖']])
  const say = text => ({ type: 'text', text })
  const call = (name, args) => ({ type: 'tool-call', name, arguments: JSON.stringify(args), id: `case_${++total}` })
  const report = (summary, evidence) => call('capy_report', { state: 'final', summary, evidence: [evidence] })
  const inspect = task => call('capy_inspect', { task })
  const accept = (task, seq) => call('capy_control', { task, action: 'accept', report_seq: seq, message: '已核对文件内容和工具记录' })
  function drive(options) {
    const agent = ctx.agents.get(options.sessionId)
    if (!agent || options.purpose) return say('fixture')
    const { self } = ctx.subagents.namesOf(agent)
    const tools = options.tools.map(tool => tool.name)
    if (process.env.CAPY_TEST_PLAIN) {
      assert.ok(!tools.some(name => name.startsWith('capy_')) && tools.includes('write'))
      assert.ok(!ctx.agentTeams.isEnabled(agent))
      assert.ok(!JSON.stringify(options.messages).includes('你是 Capy 的 Captain'))
      return say('CAPY_PLAIN_PASS')
    }
    const step = (counters.get(self) ?? 0) + 1
    counters.set(self, step)
    if (step === 1) {
      console.error('TOOLS', self, tools.join(','))
      const role = { lead: 'Captain', 'crew-1': 'Crew', 'crew-1/part-2': 'Subagent', 'check-3': 'Subagent', 'crew-4': 'Crew', 'crew-5': 'Crew' }[self]
      const prompts = options.messages.filter(m => m.role === 'system').map(m => m.content.map(b => b.text).join('')).join('')
      assert.ok(prompts.includes(`Capy 的 ${role}`), `missing ${self} instructions`)
    }
    if (step === 3 && (self === 'lead' || self === 'crew-1')) {
      assert.ok(options.messages.some(m => m.source?.kind === 'capy-report' && m.content[0].text.includes('final')), 'missing final digest')
    }
    assert.ok(step < 45, 'unexpected loop')
    const last = options.messages.findLast(m => m.role === 'tool')
    const out = last?.content.find(block => block.type === 'text')?.text
    if (self === 'lead' && expectedErrors.has(step)) {
      assert.ok(last?.isError && out.includes(expectedErrors.get(step)), `expected rejection, got ${out}`)
    } else if (self === 'crew-1' && step === 6) {
      assert.ok(last?.isError && out.includes('写入范围'), `expected file scope rejection, got ${out}`)
    } else if (last?.isError) throw new Error(`${self} step ${step} failed ${out}`)
    const value = () => JSON.parse(out)
    if (self === 'lead') {
      assert.ok(tools.includes('capy_dispatch') && !tools.includes('write') && !tools.includes('team_task_update'))
      switch (step) {
        case 1: return call('capy_dispatch', { title: '验证分工', brief: '核对输入文件并创建结果文件', acceptance: '检查文件内容', write_scopes: ['result.txt'] })
        case 2: assert.ok(value().started); return call('capy_wait', { seconds: 8 })
        case 3: return inspect('task-1')
        case 4: assert.equal(value().report.state, 'final'); return accept('task-1', value().report.seq)
        case 5: assert.equal(value().task.status, 'completed'); return call('capy_board', { completed: true })
        case 6: assert.deepEqual(value().tasks.map(row => row.status), ['completed', 'completed']); return call('capy_notes', { note: '本轮只核对输入' })
        case 7: assert.equal(value().saved, true); return call('capy_notes', {})
        case 8:
          assert.equal(value().note, '本轮只核对输入')
          return call('capy_dispatch', { title: '验证续接', brief: '等待具体文件名', acceptance: '必须读取指定文件', write_scopes: [], kind: 'check' })
        case 9: assert.ok(value().started); return call('capy_wait', { seconds: 8 })
        case 10: return inspect('task-3')
        case 11:
          assert.ok(options.messages.some(m => m.source?.kind === 'capy-report' && m.content[0].text.includes('needs_you')))
          assert.equal(value().report.state, 'needs_you')
          blockerSeq = value().report.seq
          return accept('task-3', blockerSeq)
        case 12: return call('capy_control', { action: 'steer', task: 'task-3', message: 'STEER_INPUT 请核查 input.txt' })
        case 13: assert.ok(value().delivered); return call('capy_wait', { seconds: 8 })
        case 14: return accept('task-3', blockerSeq)
        case 15: return inspect('task-3')
        case 16:
          assert.equal(value().report.state, 'final')
          assert.ok(value().report.seq > blockerSeq)
          return accept('task-3', value().report.seq)
        case 17: assert.equal(value().task.status, 'completed'); return call('capy_notes', { scope: 'crew', note: 'TEAM_CONVENTION' })
        case 18: return call('capy_dispatch', { title: '检查范围', brief: '核对输入', acceptance: '实际读取', write_scopes: ['lib'] })
        case 19: assert.equal(value().worker, 'crew-4'); return call('capy_wait', { seconds: 8 })
        case 20: return call('capy_dispatch', { title: '禁止冲突', brief: '检查范围', acceptance: '需要先完成前置工作', write_scopes: ['Lib/file.js'] })
        case 21: return call('capy_dispatch', { title: '工作交接', brief: '核对输入', acceptance: '实际读取', write_scopes: ['lib/file.js'], blocked_by: ['task-4'] })
        case 22: assert.equal(value().started, false); return call('capy_control', { task: 'task-5', action: 'start' })
        case 23: return inspect('task-4')
        case 24: assert.ok(value().report, out); return accept('task-4', value().report.seq)
        case 25: return call('capy_control', { task: 'task-5', action: 'start' })
        case 26: assert.equal(value().worker, 'crew-5'); return call('capy_wait', { seconds: 8 })
        case 27: return inspect('task-5')
        case 28: return accept('task-5', value().report.seq)
        case 29:
        case 30:
          if (step === 29) assert.equal(value().task.status, 'completed')
          return call('capy_dispatch', { title: '并行中断测试', brief: '等待父级中断', acceptance: '取消后不得自动关单', write_scopes: [`separate-${step}`] })
        case 31: return call('capy_board', {})
        case 32:
          assert.deepEqual(value().tasks.map(t => t.activity), ['running', 'running'])
          return call('capy_control', { action: 'stop', task: 'task-6' })
        case 33:
          assert.deepEqual(value().interrupted, ['crew-6'])
          return call('capy_control', { action: 'stop', task: 'task-7' })
        case 34: assert.deepEqual(value().interrupted, ['crew-7']); return call('capy_wait', { seconds: 5 })
        case 35: return call('capy_board', {})
        default:
          if (!value().tasks) return call('capy_board', {})
          if (value().tasks.length === 0) return say('CAPY_HOST_PASS')
          if (value().tasks.some(t => t.activity === 'running')) return call('capy_wait', { seconds: 5 })
          assert.ok(value().tasks.every(t => t.status !== 'completed'))
          return call('capy_control', { action: 'drop', task: value().tasks[0].id, message: '已验证中断' })
      }
    }
    if (self === 'crew-4' || self === 'crew-5') {
      const input = options.messages.filter(m => m.role === 'user').flatMap(m => m.content).map(b => b.text).join('\n')
      assert.ok(input.includes('TEAM_CONVENTION') && !input.includes('本轮只核对输入'))
      if (step === 1) return call('read', { file_path: 'input.txt' })
      if (step === 2) return say('已读文件，漏交正式回报')
      if (step === 3) {
        assert.ok(input.includes('上级仍在等待本轮回报'))
        return report('读取完成', '核对 input.txt 实际内容')
      }
      if (step === 4) return say('已核查')
    }
    if (self === 'check-3') {
      if (step === 1) {
        checkId = agent.id
        assert.ok(!tools.includes('capy_dispatch') && !tools.includes('write'))
        return call('capy_report', { state: 'needs_you', summary: '缺少文件名', asks: ['请选择文件'] })
      }
      assert.equal(agent.id, checkId)
      const resumed = options.messages.some(m => m.role === 'user' && m.content.some(b => b.text?.includes('STEER_INPUT')))
      if (!resumed) return say('等待指定文件')
      if (!checkResumed) {
        checkResumed = true
        return call('read', { file_path: 'input.txt' })
      }
      if (out.includes('CAPY_INPUT')) return report('已核查指定文件', '核对文件内容')
      return say('核查完成')
    }
    if (self === 'crew-1') {
      assert.ok(tools.includes('capy_dispatch') && tools.includes('write') && !tools.includes('ask_user_question'))
      switch (step) {
        case 1: return call('capy_dispatch', { title: '只读核查', brief: '读取 input.txt', acceptance: '回报实际内容', write_scopes: [] })
        case 2: assert.ok(value().started); return call('capy_wait', { seconds: 6 })
        case 3: return inspect('task-2')
        case 4: assert.ok(value().evidence.some(row => row.tool === 'read' && row.excerpt.includes('CAPY_INPUT'))); return accept('task-2', value().report.seq)
        case 5: assert.equal(value().task.status, 'completed'); return call('write', { file_path: 'outside.txt', content: 'WRONG_SCOPE' })
        case 6: return call('write', { file_path: 'result.txt', content: 'CAPY_OUTPUT' })
        case 7: return call('read', { file_path: 'result.txt' })
        case 8: assert.match(out, /CAPY_OUTPUT/); return report('文件已交付', '回读 result.txt 为 CAPY_OUTPUT')
        case 9: return say('已验证并回报')
      }
    }
    if (self === 'crew-1/part-2') {
      assert.ok(tools.includes('read') && !tools.includes('write') && !tools.includes('capy_dispatch'))
      switch (step) {
        case 1: return call('read', { file_path: 'input.txt' })
        case 2: assert.match(out, /CAPY_INPUT/); return report('输入正确', 'input.txt 为 CAPY_INPUT')
        case 3: return say('只读核查完成')
      }
    }
    throw new Error(`unexpected ${self} ${step}`)
  }
  ctx.on('agent/created', async ({ agent }) => {
    if (!process.env.CAPY_TEST_PLAIN && agent.session.header.origin !== 'subagent') await ctx.agentPresets.select(agent, 'capy')
  })
  ctx.on('llm/stream', async function* (options) {
    try {
      const current = ctx.agents.get(options.sessionId)
      if (current && ['crew-6', 'crew-7'].includes(ctx.subagents.namesOf(current).self)) {
        const signal = AbortSignal.any([options.signal, AbortSignal.timeout(10000)])
        if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        assert.ok(options.signal.aborted, 'child was never interrupted')
        return
      }
      const block = drive(options)
      yield* stream(block)
    } catch (error) {
      console.error('FIXTURE_ERROR', error.stack)
      yield* stream(say('CAPY_HOST_FAIL'))
    }
  })
}
