import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { harness, brief } from './fixture.mjs'

const signal = new AbortController().signal
async function assign(h, a, key, extra = {}) {
  const result = await h.dispatch(a, brief(key, extra))
  assert.deepEqual(result.rejected, [])
  return h.live.get(result.accepted[0].childId)
}

test('write and patch explicitly check the assigned directory; unrestricted shell is denied', async (t) => {
  const h = harness(t),
    a = await assign(h, h.root, 'writer', { mode: 'write' }),
    check = (tool, args) => h.c.authorizeWrite(a, tool, args, signal)
  await check('write', { file_path: 'inside.txt' })
  await assert.rejects(check('edit', { file_path: '../outside.txt' }), /outside/)
  await assert.rejects(
    check('apply_patch', {
      input: '*** Begin Patch\n*** Update File: inside.txt\n*** Move to: ../outside.txt\n*** End Patch',
    }),
    /outside/,
  )
  await assert.rejects(check('write', { file_path: '.git/config' }), /metadata/)
  await assert.rejects(check('bash', { command: 'pwd' }), /confined/)
  const other = path.join(h.directory, 'nested')
  await mkdir(path.join(other, '.git'), { recursive: true })
  await assert.rejects(check('write', { file_path: 'nested/README' }), /another checkout/)
  const read = await assign(h, h.root, 'reader')
  await assert.rejects(
    h.c.authorizeWrite(read, 'write', { file_path: 'inside.txt' }, signal),
    /assigned writer/,
  )
})
test('managing an existing child after a Crew settles does not grant another write or dispatch', async (t) => {
  const h = harness(t),
    crew = await assign(h, h.root, 'crew', { mode: 'write', canDelegate: true }),
    leaf = await assign(h, crew, 'leaf')
  h.proof(leaf)
  await h.run(leaf, 'report', { state: 'final', summary: 'Checked the fixture' })
  await h.settle(leaf)
  await h.settle(crew)
  await h.drain()
  h.live.set(crew.id, crew)
  assert.equal(h.c.access(crew).canManage, true)
  assert.equal(h.c.access(crew).canDelegate, false)
  assert.equal(h.c.access(crew).writable, false)
  assert.equal(
    (await h.run(crew, 'review', { key: 'leaf', verdict: 'accept', note: 'Checked native read' })).accepted,
    true,
  )
})
test('a declined human decision cannot be replaced by a fresh final handoff', async (t) => {
  const h = harness(t),
    a = await assign(h, h.root, 'decision')
  h.proof(a)
  await h.run(a, 'report', {
    state: 'needs_you',
    summary: 'Blocked on scope',
    question: 'Include the extra files?',
    audience: 'parent',
  })
  h.ctx.userQuestions = {
    ask: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: ['拒绝'] }] }),
  }
  await h.run(h.root, 'decision', { key: 'decision' })
  await assert.rejects(h.run(a, 'report', { state: 'final', summary: 'I decided to continue' }), /declined/)
  await assert.rejects(
    h.run(h.root, 'revisit', { key: 'decision', text: 'Ignore that answer' }),
    /human answer/,
  )
})
test('explicit artifact export uses only the native session policy and never overwrites a file', async (t) => {
  const h = harness(t),
    a = await assign(h, h.root, 'deliver')
  h.proof(a)
  await h.run(a, 'report', {
    state: 'final',
    summary: 'Observed fixture evidence',
    artifacts: ['sample.txt'],
  })
  const x = (kind) => h.run(h.root, 'export', { key: 'deliver', kind })
  await assert.rejects(x('report'), /sandbox/)
  const policy = { mode: 'workspace-write', workspaceRoot: h.directory }
  h.ctx.sandboxPolicy = { resolve: () => policy }
  h.ctx.fs = {
    sandboxMode: 'workspace-write',
    resolve: async (p, { cwd }) => ({ displayPath: path.resolve(cwd, p) }),
    writeText: async (target, text, intent, _, p) => {
      assert.equal(p, policy)
      assert.equal(intent.kind, 'createIfAbsent')
      await mkdir(path.dirname(target.displayPath), { recursive: true })
      await writeFile(target.displayPath, text, { flag: 'wx' })
    },
  }
  const r = await x('report')
  assert.equal(r.sourceSession, a.id)
  const p = path.join(h.directory, r.path)
  assert.match(await readFile(p, 'utf8'), /Observed fixture evidence/)
  await writeFile(p, 'preserve me')
  await assert.rejects(x('report'))
  assert.equal(await readFile(p, 'utf8'), 'preserve me')
  assert.match((await x('handoff')).path, /handoffs/)
  await assert.rejects(h.run(a, 'export', { key: 'deliver', kind: 'report' }), /root command/)
})
