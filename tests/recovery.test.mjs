import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Coordinator } from '../lib/dispatch.js'
import { Ledger } from '../lib/state.js'
import { assignedCheckout } from '../lib/compat.js'
import { harness, brief } from './fixture.mjs'

async function owner(h, key, extra = {}) {
  const r = await h.dispatch(h.root, brief(key, extra))
  assert.equal(r.rejected.length, 0)
  return h.live.get(r.accepted[0].childId)
}
const final = (h, a, extra = {}) => h.run(a, 'report', { state: 'final', summary: 'Local report', ...extra })
const accept = (h, k) =>
  h.run(h.root, 'review', { key: k, verdict: 'accept', note: 'Inspected native evidence' })

test('recovery distinguishes native publication, a stored turn close, and missing evidence', async (t) => {
  const h = harness(t),
    a = await owner(h, 'replay')
  h.proof(a)
  await final(h, a)
  await h.settle(a)
  await h.drain()
  await h.c.ledger.task(h.root.id, 'replay', (v) => {
    delete v.terminal
  })
  let c = new Coordinator(h.ctx, new Ledger(h.table))
  await c.run('status', h.root, {})
  assert.equal(c.ledger.read('root').tasks[0].terminal.reason, 'completed')
  h.members.clear()
  c = new Coordinator(h.ctx, new Ledger(h.table))
  await c.run('status', h.root, {})
  assert.equal(c.ledger.read('root').tasks[0].phase, 'uncertain')
  assert.equal(h.messages.length, 0)
  const retry = await c.run('dispatch', h.root, { briefs: [brief('replay')] })
  assert.equal(retry.accepted.length, 0)
  assert.equal(h.members.size, 0)
})
test('no-change must be explicit and backed by observations, no fabricated mutations', async (t) => {
  const h = harness(t),
    a = await owner(h, 'same', { mode: 'write' })
  h.proof(a)
  await final(h, a)
  await h.settle(a)
  await h.drain()
  await assert.rejects(accept(h, 'same'), /native edit/)
  await h.run(h.root, 'revisit', {
    key: 'same',
    text: 'Verify whether the requested behavior already exists',
  })
  h.proof(a)
  await final(h, a, { outcome: 'no-change' })
  await h.settle(a)
  await h.c.settled('root', 'same', 1, 'revisit', 'completed')
  assert.equal((await accept(h, 'same')).accepted, true)
})
test('a read or unrelated successful command cannot erase an unresolved failed validation', async (t) => {
  const h = harness(t),
    a = await owner(h, 'checks', { mode: 'write' })
  h.proof(a, 'write')
  h.proof(a, 'pwsh', 'node --test', '[exit code: 1]')
  await final(h, a)
  await h.settle(a)
  await h.drain()
  await h.run(h.root, 'revisit', { key: 'checks', text: 'Fix the failure and rerun' })
  h.proof(a, 'read')
  h.proof(a, 'pwsh', 'pwd', 'a directory')
  await final(h, a)
  await h.settle(a)
  await h.c.settled('root', 'checks', 1, 'retry', 'completed')
  await assert.rejects(accept(h, 'checks'), /rerun that check/)
})
test('late human approval cannot revive a manually stopped subtree', async (t) => {
  const h = harness(t),
    a = await owner(h, 'ask')
  await h.run(a, 'report', {
    state: 'needs_you',
    summary: 'Choice needed',
    audience: 'human',
    question: 'Continue?',
  })
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  h.ctx.userQuestions = {
    ask: async ({ questions }) => {
      entered.resolve()
      await release.promise
      return { answers: [{ id: questions[0].id, selected: ['继续'] }] }
    },
  }
  const pending = h.run(h.root, 'decision', { key: 'ask' })
  await entered.promise
  await assert.rejects(h.run(h.root, 'decision', { key: 'ask' }), /already/)
  await h.run(h.root, 'stop', { key: 'ask' })
  release.resolve()
  await assert.rejects(pending, /stale/)
  assert.deepEqual(h.messages, [])
})
test('nonblocking human answer wakes exactly its owner; a repeated decision does not send again', async (t) => {
  const h = harness(t),
    a = await owner(h, 'choose')
  await h.run(a, 'report', {
    state: 'needs_you',
    summary: 'Choice needed',
    audience: 'human',
    question: 'Which file?',
  })
  h.ctx.userQuestions = {
    ask: async ({ questions }) => ({
      answers: [{ id: questions[0].id, selected: [], custom: 'the local fixture' }],
    }),
  }
  await h.run(h.root, 'decision', { key: 'choose' })
  assert.equal(h.messages.length, 1)
  assert.equal(h.messages[0].to, a.id)
  await assert.rejects(h.run(h.root, 'decision', { key: 'choose' }), /no open/)
})
test('a direct human reply in Crew is captured as already delivered, not sent to the parent twice', async (t) => {
  const h = harness(t),
    a = await owner(h, 'direct')
  const s = a.session
  s.add('user/message', { source: { kind: 'user', rpcId: 'from-ui' } })
  h.proof(a)
  s.add('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'The value is 42.' }] } })
  await h.settle(a)
  await h.drain()
  const r = (await h.run(h.root, 'status', { key: 'direct' })).tasks[0]
  assert.equal(r.phase, 'review')
  assert.equal(r.lastHumanReply.summary, 'The value is 42.')
  assert.equal(r.report.answeredInCrew, true)
  assert.equal(h.messages.length, 0)
})
test('selection is limited to branches actually recorded by DSH and still bound to that checkout', async (t) => {
  const h = harness(t),
    base = await realpath(h.directory),
    wt = path.join(base, '.agents', 'worktrees', 'independent'),
    admin = path.join(base, '.git', 'worktrees', 'independent')
  await mkdir(wt, { recursive: true })
  await mkdir(admin, { recursive: true })
  await writeFile(path.join(wt, '.git'), 'gitdir: ' + admin)
  await writeFile(path.join(admin, 'gitdir'), path.join(wt, '.git'))
  await writeFile(path.join(admin, 'HEAD'), 'ref: refs/heads/feature')
  h.ctx.worktrees = {}
  h.ctx.sessionQuery = {
    observeSession: async () => ({
      projections: {
        values: {
          worktree: [{ owned: true, worktree: { path: wt, branch: 'feature', repositoryRoot: base } }],
        },
      },
      [Symbol.dispose]() {},
    }),
  }
  assert.equal((await assignedCheckout(h.ctx, h.root, 'feature')).cwd, await realpath(wt))
  await assert.rejects(assignedCheckout(h.ctx, h.root, '../../elsewhere'), /not a worktree/)
  await writeFile(path.join(admin, 'HEAD'), 'ref: refs/heads/other')
  await assert.rejects(assignedCheckout(h.ctx, h.root, 'feature'), /identity or branch/)
})
