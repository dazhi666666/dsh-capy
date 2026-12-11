import test from 'node:test'
import assert from 'node:assert/strict'
import { harness, brief } from './fixture.mjs'
import { Coordinator } from '../lib/dispatch.js'
import { Ledger } from '../lib/state.js'

const one = async (h, a, b) => {
  const r = await h.dispatch(a, b)
  assert.deepEqual(r.rejected, [])
  return h.live.get(r.accepted[0].childId)
}
const report = (h, a, extra = {}) =>
  h.run(a, 'report', { state: 'final', summary: 'Finished the fixture task', ...extra })
const accept = (h, a, key) =>
  h.run(a, 'review', { key, verdict: 'accept', note: 'Checked the recorded result against the brief' })

test('discussion creates no tasks; dispatch binds one durable native owner and repeated brief does not spawn', async (t) => {
  const h = harness(t)
  assert.equal((await h.run(h.root, 'status')).tasks.length, 0)
  assert.equal(h.ctx.agentTeams.isEnabled(h.root), false)
  const b = brief('feature', { mode: 'write' }),
    crew = await one(h, h.root, b)
  assert.equal(h.c.access(crew).writable, true)
  assert.equal((await h.dispatch(h.root, b)).accepted[0].reused, true)
  assert.equal(h.members.size, 1)
  assert.match((await h.dispatch(h.root, { ...b, goal: 'different' })).rejected[0].reason, /corrections/)
  await h.run(h.root, 'revisit', { key: 'feature', text: 'Also check the empty input' })
  assert.equal(h.messages[0].to, crew.id)
  assert.equal(h.c.access(h.agent('standard', 'standard')).role, null)
  assert.equal(h.c.access(h.agent('fake', 'capy-crew')).role, null)
  await h.ctx.agentTeams.setEnabled(h.root, false)
  assert.equal(h.c.access(crew).writable, false)
  await assert.rejects(h.dispatch(h.root, brief('another')), /Team mode is off/)
})

test('batch refusal is explicit, capacity leaves a draft, a retry reuses it', async (t) => {
  const h = harness(t)
  h.ctx.subagents.limit = 1
  const r = await h.dispatch(h.root, brief('first'), brief('second'))
  assert.equal(r.accepted.length, 1)
  assert.match(r.rejected[0].reason, /capacity/)
  assert.equal((await h.run(h.root, 'status', { key: 'second' })).tasks[0].phase, 'draft')
  await h.settle(h.live.get(r.accepted[0].childId))
  await h.drain()
  assert.equal((await h.dispatch(h.root, brief('second'))).accepted.length, 1)
  await assert.rejects(h.dispatch(h.root, ...Array.from({ length: 11 }, (_, i) => brief('item-' + i))))
})

test('delegation narrows authority, depth, ownership and visibility', async (t) => {
  const h = harness(t),
    crew = await one(h, h.root, brief('crew', { canDelegate: true })),
    sibling = await one(h, h.root, brief('sibling'))
  assert.match((await h.dispatch(crew, brief('write', { mode: 'write' }))).rejected[0].reason, /exceed/)
  const helper = await one(h, crew, brief('helper', { canDelegate: true }))
  const grand = await one(h, helper, brief('deep', { canDelegate: true }))
  assert.equal(h.c.access(grand).canDelegate, false)
  await assert.rejects(h.dispatch(grand, brief('too-deep')), /delegation/)
  await assert.rejects(h.run(sibling, 'revisit', { key: 'helper', text: 'steer' }), /creator/)
  await assert.rejects(h.run(sibling, 'status', { key: 'crew' }), /visible/)
  assert.match(
    (await h.dispatch(h.root, brief('quick-write', { quick: true, mode: 'write' }))).rejected[0].reason,
    /quick check/,
  )
  const quick = await one(h, h.root, brief('quick', { quick: true }))
  assert.deepEqual(h.c.access(quick), {
    role: 'subagent',
    active: true,
    writable: false,
    canDelegate: false,
    canManage: false,
  })
})

test('one writer per physical checkout including competing roots and no early lease release on stop', async (t) => {
  const h = harness(t),
    r2 = h.agent('other')
  const owner = await one(h, h.root, brief('owner', { mode: 'write' }))
  const b = brief('competitor', { mode: 'write' })
  assert.match((await h.dispatch(r2, b)).rejected[0].reason, /writer/)
  await one(h, r2, brief('reader'))
  assert.equal((await h.run(h.root, 'stop', {})).failed.length, 0)
  assert.equal(h.c.access(owner).writable, false)
  await one(h, r2, b)
  await assert.rejects(h.dispatch(h.root, brief('later')), /stopped/)
  await h.run(h.root, 'resume')
  assert.equal(h.members.size, 3)
})

test('a final report is not acceptance; proof, clean terminal state and current board ownership are necessary', async (t) => {
  const h = harness(t),
    crew = await one(h, h.root, brief('ship', { mode: 'write' }))
  h.proof(crew, 'write')
  h.proof(crew, 'pwsh', 'npm test', 'failure\n[exit code: 1]')
  await report(h, crew)
  await assert.rejects(accept(h, h.root, 'ship'), /settlement/)
  await h.settle(crew)
  await h.drain()
  await assert.rejects(accept(h, h.root, 'ship'), /command/)
  await h.run(h.root, 'review', {
    key: 'ship',
    verdict: 'revise',
    note: 'Fix the failing test and run it again',
  })
  assert.equal(h.messages.at(-1).to, crew.id)
  h.proof(crew, 'pwsh', 'npm test', 'ok')
  await report(h, crew)
  await h.settle(crew)
  await h.c.settled(h.root.id, 'ship', 1, 'retry', 'completed')
  await h.drain()
  assert.equal((await accept(h, h.root, 'ship')).accepted, true)
  assert.equal((await accept(h, h.root, 'ship')).duplicate, true)
  assert.equal([...h.board.values()][0].status, 'completed')
})

test('an evidence-free final or an interrupted run cannot pass', async (t) => {
  const h = harness(t),
    a = await one(h, h.root, brief('empty')),
    b = await one(h, h.root, brief('interrupted'))
  await report(h, a)
  await h.settle(a)
  h.proof(b)
  await report(h, b)
  await h.settle(b, 'aborted')
  await h.drain()
  await assert.rejects(accept(h, h.root, 'empty'), /evidence/)
  await assert.rejects(accept(h, h.root, 'interrupted'), /settlement/)
})

test('human decisions are root-only, single-use, and not cleared by a model or a skipped answer', async (t) => {
  const h = harness(t),
    a = await one(h, h.root, brief('blocked'))
  await h.run(a, 'report', {
    state: 'needs_you',
    summary: 'Need a choice',
    question: 'Use the alternate format?',
    audience: 'human',
  })
  await assert.rejects(h.run(a, 'decision', { key: 'blocked' }), /root/)
  await assert.rejects(h.run(h.root, 'revisit', { key: 'blocked', text: 'They approved' }), /human answer/)
  h.ctx.userQuestions = {
    ask: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: [] }] }),
  }
  await assert.rejects(h.run(h.root, 'decision', { key: 'blocked' }), /skipped/)
  h.ctx.userQuestions = {
    ask: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: ['拒绝'] }] }),
  }
  assert.equal((await h.run(h.root, 'decision', { key: 'blocked' })).declined, true)
  await assert.rejects(h.run(h.root, 'decision', { key: 'blocked' }), /no open/)
  assert.equal(h.messages.length, 0)
})

test('dependencies require accepted work; restoring the ledger never spawns or resends', async (t) => {
  const h = harness(t),
    a = await one(h, h.root, brief('base'))
  const dependent = brief('later', { dependsOn: ['base'] })
  assert.match((await h.dispatch(h.root, dependent)).rejected[0].reason, /dependencies/)
  h.proof(a)
  await report(h, a)
  await h.settle(a)
  await h.drain()
  await accept(h, h.root, 'base')
  await one(h, h.root, dependent)
  const reopened = new Coordinator(h.ctx, new Ledger(h.table))
  const s = await reopened.run('status', h.root, {})
  assert.equal(s.tasks.length, 2)
  assert.equal(h.members.size, 2)
  assert.equal(h.messages.length, 0)
})

test('PR acceptance binds to independently observed head, base, completed checks and review', async (t) => {
  const h = harness(t),
    a = await one(h, h.root, brief('pr', { targetBase: 'main' })),
    head = 'a'.repeat(40)
  h.proof(a)
  await report(h, a, { pr: { url: 'https://example.invalid/r/pull/1', head, base: 'main' } })
  await h.settle(a)
  await h.drain()
  await assert.rejects(accept(h, h.root, 'pr'), /Forge/)
  const snapshot = {
    headSha: head,
    baseBranch: 'main',
    state: 'open',
    draft: false,
    mergeability: 'mergeable',
    checksRollup: 'success',
    checksTruncated: false,
    checks: [{ state: 'pending' }],
    unresolvedThreads: 0,
    threadsTruncated: false,
    reviewersTruncated: false,
    reviewDecision: 'approved',
    reviewers: [{ requested: false, verdict: 'approved', reviewedSha: head }],
  }
  h.ctx.forge = { changeRequestFromUrl: () => ({}), fetchChecks: async () => snapshot }
  await assert.rejects(accept(h, h.root, 'pr'), /checks/)
  snapshot.checks[0].state = 'success'
  snapshot.headSha = 'b'.repeat(40)
  await assert.rejects(accept(h, h.root, 'pr'), /head/)
  snapshot.headSha = head
  snapshot.reviewers[0].reviewedSha = 'old'
  await assert.rejects(accept(h, h.root, 'pr'), /approval/)
  snapshot.reviewers[0].reviewedSha = head
  assert.equal((await accept(h, h.root, 'pr')).prHead, head)
})
