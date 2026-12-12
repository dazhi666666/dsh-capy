import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { Coordinator } from '../lib/dispatch.js'
import { Ledger } from '../lib/state.js'
import { harness, brief } from './fixture.mjs'

test('root notes persist without starting Team; only the current agreement is sent to workers', async t => {
  const h = harness(t)
  const notes = (input, actor = h.root) => h.run(actor, 'notes', input)
  const prompts = []
  const spawn = h.ctx.subagents.startActivation
  h.ctx.subagents.startActivation = spec => {
    prompts.push(spec.prompt[0].text)
    return spawn(spec)
  }
  assert.deepEqual(await notes({}), { scope: 'captain', note: '' })
  await notes({ note: 'private plan' })
  await notes({ scope: 'crew', note: 'common rule' })
  assert.equal(h.ctx.agentTeams.isEnabled(h.root), false)
  assert.equal((await notes({}, h.agent('other'))).note, '')
  assert.equal((await new Coordinator(h.ctx, new Ledger(h.table)).run('notes', h.root)).note, 'private plan')
  await assert.rejects(notes({ note: 'x'.repeat(6001) }))
  await assert.rejects(notes({ scope: 'global' }))
  const { accepted } = await h.dispatch(h.root, brief('crew', { canDelegate: true }))
  const child = h.live.get(accepted[0].childId)
  await assert.rejects(notes({}, child), /only Captain/)
  await assert.rejects(notes({ scope: 'crew', note: 'override' }, child), /only Captain/)
  await h.dispatch(child, brief('audit'))
  assert.equal(prompts.length, 2)
  for (const text of prompts) {
    assert.match(text, /common rule/)
    assert.doesNotMatch(text, /private plan/)
  }
  await notes({ scope: 'crew', note: 'new rule' })
  await h.run(h.root, 'revisit', { key: 'crew', text: 'continue' })
  assert.match(h.messages.at(-1).blocks[0].text, /new rule/)
  await notes({ scope: 'crew', note: '' })
  await h.run(h.root, 'revisit', { key: 'crew', text: 'continue' })
  assert.doesNotMatch(h.messages.at(-1).blocks[0].text, /new rule|private plan/)
  assert.equal((await notes({ scope: 'crew' })).note, '')
  assert.doesNotMatch(JSON.stringify(await h.run(h.root, 'status')), /private plan/)
})

async function waiting(t) {
  const h = harness(t)
  const events = new EventEmitter()
  h.ctx.on = (event, handler) => {
    events.on(event, handler)
    return () => events.off(event, handler)
  }
  const wait = (signal, input = { seconds: 5 }) => h.c.run('wait', h.root, input, signal)
  assert.deepEqual(await wait(), { reason: 'idle' })
  const { accepted } = await h.dispatch(h.root, brief('audit'))
  const child = h.live.get(accepted[0].childId)
  t.after(() => {
    assert.equal(h.c.waiters.size, 0)
    assert.deepEqual(events.eventNames(), [])
  })
  return { ...h, wait, events, child }
}

test('waiting releases the ledger queue so native settlement can wake the parent', async t => {
  const h = await waiting(t)
  await assert.rejects(h.run(h.child, 'wait'), /manager/)
  for (const seconds of [0, 1.5, 3601]) await assert.rejects(h.wait(undefined, { seconds }))
  const result = h.wait()
  await setImmediate()
  assert.equal(h.c.waiters.size, 1)
  h.proof(h.child)
  await h.run(h.child, 'report', { state: 'final', summary: 'ok' })
  await h.settle(h.child)
  assert.deepEqual(await result, { reason: 'settled' })
  assert.deepEqual(await h.wait(), { reason: 'idle' })
  assert.equal((await h.run(h.root, 'status')).tasks[0].phase, 'review')
})

test('wait handles pending and new input without consuming it or reacting to other sessions', async t => {
  const h = await waiting(t)
  const result = h.wait()
  await setImmediate()
  h.child.inbox.nextStep.push({ id: 1 })
  h.events.emit('agent/inbox/inserted', { agent: h.child })
  h.events.emit('agent/disposed', { agent: h.child })
  await setImmediate()
  assert.equal(h.c.waiters.size, 1)
  h.root.inbox.nextStep.push({ id: 2 })
  h.events.emit('agent/inbox/inserted', { agent: h.root })
  assert.deepEqual(await result, { reason: 'input' })
  assert.deepEqual(await h.wait(), { reason: 'input' })
  assert.equal(h.root.inbox.nextStep.length, 1)
})

test('a cold owner recovered without a terminal event does not cause a phantom wait', async t => {
  const h = await waiting(t)
  h.live.delete(h.child.id)
  const restored = new Coordinator(h.ctx, new Ledger(h.table))
  assert.deepEqual(await restored.run('wait', h.root, { seconds: 1 }), { reason: 'idle' })
  assert.equal((await restored.run('status', h.root)).tasks[0].phase, 'blocked')
  assert.equal(h.messages.length, 0)
})

test('timeout, abort, disposal, stop and unload all clean up waits', async t => {
  const h = await waiting(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const timeout = h.wait(undefined, {})
  await setImmediate()
  t.mock.timers.tick(120000)
  assert.deepEqual(await timeout, { reason: 'timeout' })
  assert.equal((await h.run(h.root, 'status')).tasks[0].phase, 'working')
  t.mock.timers.reset()
  const ctrl = new AbortController()
  const aborted = h.wait(ctrl.signal)
  await setImmediate()
  ctrl.abort(Error('cancelled'))
  await assert.rejects(aborted, /cancelled/)
  const disposed = h.wait()
  await setImmediate()
  h.events.emit('agent/disposed', { agent: h.root })
  assert.deepEqual(await disposed, { reason: 'disposed' })
  const stopped = h.wait()
  await setImmediate()
  await h.run(h.root, 'stop', { key: 'audit' })
  assert.deepEqual(await stopped, { reason: 'stopped' })
  await h.dispatch(h.root, brief('another'))
  const unloaded = assert.rejects(h.wait(), /unloaded/)
  await setImmediate()
  await h.c.close()
  await unloaded
})
