import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { assignment, denial, identity, overlaps, scopesOf, settings, visibleTools } from '../capy/src/policy.js'
import { hasTeamSelection, inspected, lastNote, makeReport, observe, reviewTrace, waitForInput } from '../capy/src/records.js'

const config = settings()
const task = { id: 'task-1', status: 'in_progress', ownerId: 'child', description: '[Capy/1 crew lead]\nBuild', writeScopes: ['src'] }
const root = { id: 'root', session: { header: {} } }
const agent = { id: 'child', session: { header: { origin: 'subagent', delegationDepth: 1, parentSession: root.id } } }
const runner = {
  subagents: {
    rootOf: () => root,
    namesOf: caller => caller === root ? { self: 'lead' } : { self: 'crew-1', parent: 'lead' },
  },
  agentTeams: { getTask: () => task, listTasks: () => [task] },
  workingDirectory: { get: () => path.resolve('testroot') },
  get: () => undefined,
}

test('settings reject misspellings and unbounded fan-out depth or waits', () => {
  for (const bad of [{ maxDepth: 3 }, { maxDepth: null }, { waitSeconds: 0 }, { evidenceLimit: 1.1 }, { model: 'foo' }]) {
    assert.throws(() => settings(bad))
  }
  assert.ok(!visibleTools(identity(runner, agent), settings({ maxDepth: 1 })).has('capy_dispatch'))
})

test('component scope overlap, separators, Windows case and path validation', () => {
  assert.ok(overlaps(scopesOf(['./Src\\modules/']), ['src/modules/util.ts']))
  assert.ok(!overlaps(['src/lib'], ['src/library']))
  for (const p of ['', '.', '..', 'x/..', 'a/../b', 'D:\\data', '//dev', '/root', 'a:*', 'x/.git', '.git', 'a//b', 'src/*.ts']) {
    assert.throws(() => scopesOf([p]), p)
  }
})

test('only native names, parent and task identity grant a worker role', () => {
  assert.equal(identity(runner, root).role, 'Captain')
  assert.equal(identity(runner, agent).role, 'Crew')
  assert.equal(assignment({ ...task, description: 'unrelated' }), undefined)
  const rogue = { ...runner, subagents: { ...runner.subagents, namesOf: () => ({ self: 'crew-5', parent: 'lead' }) } }
  assert.throws(() => identity(rogue, agent), /归属/)
  assert.throws(() => identity(runner, { ...agent, session: root.session }), /分派树/)
})

test('guard blocks stale direct calls, path traversal, delegated areas, closed tasks and plan-mode commands', () => {
  const guard = (name, file, ctx = runner) => denial(ctx, config, { name, agent, arguments: { file_path: file } })
  assert.equal(guard('write', 'src/a.js'), undefined)
  assert.ok(guard('edit', 'src/../elsewhere'))
  assert.ok(guard('write', path.resolve('otherroot', 'src/a.js')))
  assert.ok(guard('team_task_update'))
  assert.ok(guard('subagent'))
  assert.ok(guard('pwsh', null, { ...runner, get: () => ({ get: () => ({ active: false, pending: true }) }) }))
  const tasks = { ...runner, agentTeams: {
    ...runner.agentTeams,
    listTasks: () => [task, { ...task, id: 'task-2', description: '[Capy/1 part crew-1]\nChild', writeScopes: ['src/ui'] }],
  } }
  assert.ok(guard('edit', 'src/ui/a', tasks))
  assert.equal(guard('edit', 'src/data/a', tasks), undefined)
  assert.ok(guard('edit', 'src/a', { ...runner, agentTeams: { getTask: () => ({ ...task, status: 'completed' }) } }))
  assert.ok(denial(runner, config, { name: 'write', agent: root }))
})

test('read-only roles cannot mutate, run shell, ask the user or start a deeper branch', () => {
  const allowed = visibleTools({ role: 'Subagent', depth: 1, task: { writeScopes: [] } }, config)
  for (const name of ['bash', 'pwsh', 'write', 'edit', 'apply_patch', 'ask_user_question', 'capy_dispatch', 'capy_control']) assert.ok(!allowed.has(name))
  assert.ok(allowed.has('capy_report') && allowed.has('read'))
})

test('working stays local, needs_you requires questions and final needs evidence and settled subtasks', () => {
  const member = identity(runner, agent)
  let conclusions = 0
  const exec = { agent, concludeTurn() { conclusions++ } }
  const report = args => makeReport(runner, exec, member, { summary: 'message', ...args })
  report({ state: 'working' })
  assert.equal(conclusions, 0)
  assert.throws(() => report({ state: 'needs_you' }), /asks/)
  assert.throws(() => report({ state: 'final' }), /依据/)
  assert.throws(() => report({ state: 'final', asks: ['?'], evidence: ['read'] }), /asks/)
  assert.throws(() => makeReport(runner, exec, { ...member, self: 'lead' }, { summary: 'x', state: 'final', evidence: ['read'] }), /子任务/)
  report({ state: 'needs_you', asks: ['select scope'] })
  report({ state: 'final', evidence: ['read'] })
  assert.equal(conclusions, 2)
})

const call = (seq, name) => ({ seq, type: 'tool/call', data: { name, turn: 1, callId: `c${seq}` } })
const result = (seq, meta, isError = false) => ({ seq, type: 'tool/result', data: {
  message: { source: { callId: `c${seq - 1}` }, isError, content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'token=example-value' }] }, meta,
} })
const receipt = { capy: 'report-v1', report: { state: 'final', task: task.id } }
const end = { type: 'turn/end', data: { reason: { kind: 'completed' } } }
const start = { type: 'turn/start', data: {} }
const completed = [start, call(1, 'read'), result(2), call(3, 'capy_report'), result(4, receipt), end]
const trace = events => reviewTrace({ events, inheritedEventCount: 0 }, task.id, 10)

test('evidence contains actual text only and omits private reasoning, common secrets and failed calls as proof', () => {
  const proof = trace(completed)
  assert.equal(proof.report.seq, 4)
  assert.equal(proof.end, 'completed')
  assert.equal(proof.evidence[0].excerpt, 'token=[redacted]')
  assert.equal(trace([start, call(1, 'read'), result(2, null, true), ...completed.slice(3)]).evidence[0].ok, false)
})

test('reports from another task, a failed tool, a prior turn or before another call do not count', () => {
  assert.equal(trace([...completed, start, end]).report, null)
  assert.equal(trace([...completed.slice(0, 4), result(4, receipt, true), end]).report, null)
  assert.equal(trace([...completed.slice(0, -1), call(5, 'write'), result(6), end]).report, null)
  assert.equal(reviewTrace({ events: completed, inheritedEventCount: 0 }, 'task-9', 5).report, null)
  assert.equal(trace([...completed, start, call(7, 'capy_report'), result(8, receipt), end]).evidence.length, 0)
  assert.equal(trace(completed.slice(0, -1)).end, 'unfinished')
})

test('fork prefix never transfers notes, prior inspection or Team preference', () => {
  const events = [result(1, { capy: 'note-v1', note: 'A' }), result(2, { capy: 'inspection-v1', task: task.id, seq: 4 }), { type: 'team/mode', data: { enabled: false } }]
  const view = { events, inheritedEventCount: 0 }
  assert.equal(lastNote(view), 'A')
  assert.equal(lastNote(view, 'crew'), '')
  const combined = { ...view, events: [...events, result(4, { capy: 'note-v1', scope: 'crew', note: 'team' })] }
  assert.equal(lastNote(combined, 'crew'), 'team')
  assert.equal(lastNote(combined), 'A')
  assert.ok(inspected(view, task.id, 4) && !inspected(view, task.id, 5))
  assert.equal(hasTeamSelection(view), true)
  view.inheritedEventCount = events.length
  assert.equal(lastNote(view), '')
  assert.equal(inspected(view, task.id, 4), false)
  assert.equal(hasTeamSelection(view), false)
})

test('observation leases close even on validation failure', async () => {
  let disposed = false
  const ctx = { sessionQuery: { observeSession: async () => ({ [Symbol.dispose]() { disposed = true } }) } }
  await assert.rejects(observe(ctx, 's', new AbortController().signal, () => { throw new Error('bad') }), /bad/)
  assert.ok(disposed)
})

test('wait releases listeners on input, cancellation, plugin disposal and an already pending inbox', async () => {
  const listeners = new Map()
  const ctx = { on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name) } }
  for (const cause of ['input', 'pending', 'cancel', 'unload', 'disposed']) {
    const caller = { inbox: { nextStep: cause === 'pending' ? [{}] : [] } }
    const signal = new AbortController()
    const lifetime = new AbortController()
    const promise = waitForInput(ctx, caller, signal.signal, lifetime.signal, 5)
    if (cause === 'cancel' || cause === 'unload') {
      const controller = cause === 'cancel' ? signal : lifetime
      controller.abort(new Error('stop'))
      await assert.rejects(promise, /stop/)
    } else {
      if (cause === 'input') {
        caller.inbox.nextStep.push({})
        listeners.get('agent/inbox/inserted')({ agent: caller })
      }
      if (cause === 'disposed') listeners.get('agent/disposed')({ agent: caller })
      assert.equal((await promise).reason, cause === 'disposed' ? 'disposed' : 'input')
    }
    assert.equal(listeners.size, 0)
  }
})
