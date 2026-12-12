import test from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { harness, brief } from './fixture.mjs'
import { Coordinator } from '../lib/dispatch.js'
import { Ledger } from '../lib/state.js'

const writer = (key, ...write_scopes) => brief(key, { mode: 'write', write_scopes })
const signal = new AbortController().signal
async function grant(h, task, owner = h.root) {
  const r = await h.dispatch(owner, task)
  assert.deepEqual(r.rejected, [])
  return h.live.get(r.accepted[0].childId)
}
async function check(h, agent, tool, args) {
  const release = await h.c.authorizeWrite(agent, tool, args, signal)
  release()
}

test('disjoint scoped writers can coexist; overlap and legacy checkout exclusion hold across roots and restart', async t => {
  const h = harness(t)
  const a = writer('web', './src\\ui/', 'src/ui'), b = writer('api', 'src/api')
  const batch = await h.dispatch(h.root, a, b, writer('too-wide', 'src'), writer('near', 'src/uikit'))
  assert.deepEqual(batch.accepted.map(x => x.key), ['web', 'api', 'near'])
  assert.match(batch.rejected[0].reason, /writer/)
  assert.deepEqual(h.board.get(batch.accepted[0].teamId).writeScopes, ['src/ui'])
  assert.equal((await h.dispatch(h.root, a)).accepted[0].reused, true)
  const other = h.agent('other')
  const restored = new Coordinator(h.ctx, new Ledger(h.table))
  const attempt = task => restored.run('dispatch', other, { briefs: [task] })
  assert.match((await attempt(writer('collision', 'SRC/UI/page.ts'))).rejected[0].reason, /writer/)
  assert.match((await attempt(brief('exclusive', { mode: 'write', paths: ['elsewhere'] }))).rejected[0].reason, /writer/)
  assert.equal((await attempt(writer('docs', 'docs'))).accepted.length, 1)
  await h.run(h.root, 'stop', { key: 'web' })
  assert.equal((await attempt(writer('replacement', 'src/ui'))).accepted.length, 1)
  await assert.rejects(h.run(h.root, 'revisit', { key: 'web', text: 'try again' }), /writer/)
  assert.equal(h.messages.length, 0)
})

test('working directories inside the same checkout use physical paths, not just scope strings', async t => {
  const h = harness(t)
  const nested = path.join(h.directory, 'src')
  await mkdir(nested)
  await mkdir(path.join(h.directory, '.git'))
  const r2 = h.agent('nested', 'capy-captain', await realpath(nested))
  await grant(h, writer('original', 'src/a'))
  assert.match((await h.dispatch(r2, writer('conflict', 'a/sub'))).rejected[0].reason, /writer/)
  await grant(h, writer('separate', 'src/a'), r2)
})

test('invalid or empty scopes never become an exclusive grant; read mode cannot request scopes', async t => {
  const h = harness(t)
  const invalid = ['.', '..', 'x/..', 'a/../b', 'a//b', '.git', 'x/.Git/HEAD', '/root', '\\\\remote',
    'D:\\dir', 'a:*', 'src/*.ts', 'foo.', 'foo ', 'aux.txt', 'foo\u0000bar']
  for (const value of invalid) {
    const r = await h.dispatch(h.root, writer('bad', value))
    assert.match(r.rejected[0].reason, /invalid write scope/)
  }
  assert.match((await h.dispatch(h.root, writer('empty'))).rejected[0].reason, /write_scopes/)
  assert.match((await h.dispatch(h.root, brief('reader', { write_scopes: ['src'] }))).rejected[0].reason, /write mode/)
  assert.equal(h.members.size, 0)
})

test('scope guard checks native edits, mixed patches, rename destinations, hard links and shell', async t => {
  const h = harness(t)
  const a = await grant(h, writer('ui', 'src/ui', 'README.md'))
  const run = (name, args) => check(h, a, name, args)
  assert.equal(h.c.access(a).scoped, true)
  await run('write', { file_path: 'src/ui/file' })
  await run('edit', { file_path: path.join(h.directory, 'README.md') })
  await assert.rejects(run('write', { file_path: 'src/uikit/file' }), /scope/)
  await assert.rejects(run('edit', { file_path: 'src/ui/../a' }), /scope/)
  await assert.rejects(run('edit', { file_path: 'src/ui/.git/HEAD' }), /metadata/)
  await assert.rejects(run('pwsh', { command: 'pwd' }), /exclusive/)
  await assert.rejects(run('bash', { command: 'pwd' }), /exclusive/)
  for (const extra of ['Move to: other', 'Add File: other', 'Delete File: other', 'Update File: other']) {
    await assert.rejects(run('apply_patch', { input: `*** Begin Patch\n*** Update File: README.md\n*** ${extra}\n*** End Patch` }), /scope/)
  }
  await run('apply_patch', { input: '*** Begin Patch\r\n*** Add File: src/ui/icon.js\r\n+content\r\n*** End Patch' })
  await writeFile(path.join(h.directory, 'other'), 'original')
  await link(path.join(h.directory, 'other'), path.join(h.directory, 'README.md'))
  await assert.rejects(run('edit', { file_path: 'README.md' }), /unaliased/)
})

test('scoped subgrants narrow ownership and wait for unfinished native writes, even across three levels', async t => {
  const h = harness(t)
  const crew = await grant(h, { ...writer('crew', 'src'), canDelegate: true })
  const part = { ...writer('part', 'src/ui'), canDelegate: true }
  const edit = (agent, file_path) => check(h, agent, 'edit', { file_path })
  for (const invalid of [writer('out', 'docs'), brief('wide', { mode: 'write' })])
    assert.match((await h.dispatch(crew, invalid)).rejected[0].reason, /parent/)
  const finish = await h.c.authorizeWrite(crew, 'write', { file_path: 'src/ui/file' }, signal)
  assert.match((await h.dispatch(crew, part)).rejected[0].reason, /executing/)
  finish()
  const worker = await grant(h, part, crew)
  assert.match((await h.dispatch(crew, writer('sibling', 'src/ui/x'))).rejected[0].reason, /writer/)
  const leaf = await grant(h, writer('leaf', 'src/ui/x'), worker)
  await edit(leaf, 'src/ui/x')
  await edit(crew, 'src/backend')
  await assert.rejects(edit(crew, 'src/ui/x'), /delegated/)
  await assert.rejects(edit(worker, 'src/ui/x'), /delegated/)
  await assert.rejects(edit(leaf, 'src/ui/y'), /scope/)
  await assert.rejects(edit(worker, 'src/ui'), /delegated/)
  h.proof(leaf, 'write')
  h.proof(leaf, 'read')
  await h.run(leaf, 'report', { state: 'final', summary: 'ready' })
  await h.settle(leaf)
  await h.drain()
  await assert.rejects(edit(worker, 'src/ui/x'), /delegated/)
  await h.run(worker, 'review', { key: 'leaf', verdict: 'accept', note: 'read back' })
  await edit(worker, 'src/ui/x')
  await h.run(crew, 'stop', { key: 'part' })
  await edit(crew, 'src/ui/x')
})

test('a scoped write still requires an observed change, subsequent check and no failed command', async t => {
  const h = harness(t)
  const a = await grant(h, writer('task', 'src/file'))
  h.proof(a, 'read')
  await h.run(a, 'report', { state: 'final', summary: 'claimed done' })
  await h.settle(a)
  await h.drain()
  await assert.rejects(h.run(h.root, 'review', { key: 'task', verdict: 'accept', note: 'check' }), /native edit/)
})
