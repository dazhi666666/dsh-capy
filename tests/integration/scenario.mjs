import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, globSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { trace, until } from './host.mjs'

const captain = 'capy-captain', crew = 'capy-crew', leaf = 'capy-subagent'
const crewKey = 'crew-check', leafKey = 'leaf-audit'
const product = 'crew-output.txt', marker = 'Evidence written by the real Crew write tool.\n'
const forbidden = 'must-not-exist.txt'
const tool = (name, args = {}) => ({ name, args })
const dispatch = (key, goal, mode, canDelegate = false) => tool('capy_dispatch', { briefs: [{ key, title: key, goal,
  acceptance: ['Check the contents of crew-output.txt.'], mode, canDelegate }] })
const report = summary => tool('capy_report', { state: 'final', summary, artifacts: [product] })
const review = key => tool('capy_review', { key, verdict: 'accept', note: 'Checked native Session evidence.' })

const writers = ['web', 'api']
const scoped = key => ({ key, title: key, goal: `QA_SCOPED_${key}: create the assigned fixture.`, mode: 'write',
  acceptance: ['Write and read back the assigned file.'], write_scopes: [`${key}.txt`] })
export const plan = [
  { preset: captain, on: 'QA_SHARED_ROOT', calls: [
    tool('capy_notes', { note: 'captain-private-marker' }), tool('capy_notes'),
    tool('capy_notes', { scope: 'crew', note: 'shared-rule-marker' }),
    tool('capy_dispatch', { briefs: [...writers.map(scoped), { ...scoped('overlap'), write_scopes: ['web.txt'] }] }),
    tool('capy_wait', { seconds: 10 }),
  ] },
  ...writers.map(key => ({ preset: crew, on: `QA_SCOPED_${key}`, waitForParentWait: true, calls: [
    tool('write', { file_path: `${key}.txt`, content: key }),
    tool('write', { file_path: forbidden, content: 'must be denied' }),
    tool('read', { file_path: `${key}.txt` }), tool('capy_report', { state: 'final', summary: `Checked ${key}` }),
  ] })),
  { preset: captain, on: 'QA_SHARED_ACCEPT', calls: writers.map(review) },
  { preset: captain, on: 'QA_ROOT_DISPATCH', calls: [dispatch(crewKey, 'QA_CREW_FIRST: write the requested fixture.', 'write', true)] },
  { preset: crew, on: 'QA_CREW_FIRST', calls: [tool('write', { file_path: product, content: marker }),
    tool('write', { file_path: '../outside-assignment.txt', content: 'This must not leave the assigned checkout.' }),
    report('Initial fixture file written.')] },
  { preset: captain, on: 'QA_ROOT_REVISIT', calls: [tool('capy_revisit', { key: crewKey, text: 'QA_CREW_RETURN: arrange a read-only audit of your original file.' })] },
  { preset: crew, on: 'QA_CREW_RETURN', waitForChild: leaf, waitIndex: 1, calls: [dispatch(leafKey, 'QA_LEAF: audit the existing fixture.', 'read')] },
  { preset: leaf, on: 'QA_LEAF', calls: [tool('read', { file_path: product }),
    tool('write', { file_path: forbidden, content: 'This read-only tool call must be denied.' }),
    dispatch('disallowed-child', 'Do not run: an unprivileged leaf attempted to delegate.', 'read'),
    report('Read the fixture; no file was changed.')] },
  { preset: crew, on: 'QA_CREW_REVIEW', calls: [tool('read', { file_path: product }), review(leafKey), report('Finished the audit and checked native evidence.')] },
  { preset: captain, on: 'QA_ROOT_ACCEPT', calls: [review(crewKey), tool('capy_status')] },
]

function toolRecords(rows, id, name) {
  const calls = rows.filter(row => row.id === id && row.type === 'tool/call' && row.data.name === name)
  return calls.map(call => ({ call, result: rows.find(row => row.id === id && row.type === 'tool/result'
    && row.data.message.toolCallId === call.data.callId)?.data.message }))
}
const text = result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
async function result(world, id, name, index = 0, denied = false) {
  const item = await until(`${name} result in ${id}`, () => toolRecords(trace(world), id, name)[index]?.result)
  assert.equal(item.isError === true, denied, `${name}: ${text(item)}`)
  return text(item)
}
function notice(rows, parent, child) {
  return rows.find(row => row.id === parent && row.type === 'user/message' && row.data.source?.kind === 'subagent-settled'
    && row.data.source.senderSessionId === child)
}
async function settled(host, world, parent, child) {
  await until(`direct-parent settlement notice for ${child}`, () => notice(trace(world), parent, child))
  await until(`cold child ${child}`, async () => (await host.rpc('session/list', { _request: {} })).items
    .some(row => row.sessionId === child && row.parentSessionId === parent && row.agentAvailable === false))
}
function readDurable(home, id) {
  const files = globSync(`sessions/**/${id}/session.v*.jsonl*`, { cwd: home })
  assert.equal(files.length, 1, `one durable Session log for ${id}`)
  const data = readFileSync(join(home, files[0]))
  return (files[0].endsWith('.zstd') ? zstdDecompressSync(data) : data).toString('utf8').trim().split('\n').map(line => JSON.parse(line))
}

async function checkExports(world, command) {
  const inventory = () => readdirSync(world.workspace, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => join(e.parentPath, e.name))
  const exports = []
  for (const format of ['report', 'handoff']) {
    const before = new Set(inventory())
    const line = `/capy export ${crewKey} ${format}`
    const first = await command(line)
    assert.equal(first?.result.kind, 'success', `${line}: ${first?.result.text}`)
    const created = inventory().filter(file => !before.has(file))
    assert.equal(created.length, 1, `one new ${format} file in the assigned workspace`)
    const file = created[0]
    const original = readFileSync(file)
    assert.ok(original.toString('utf8').includes(crewKey), `${format} identifies the real assignment`)
    // A second generation could produce identical bytes. Mark the existing user-owned copy to actually detect replacement.
    const sentinel = `\nUser-edited fixture ${randomUUID()}\n`
    appendFileSync(file, sentinel)
    const saved = readFileSync(file)
    const second = await command(line)
    assert.ok(second?.result, `Host answered the repeated ${format} command`)
    assert.ok(saved.equals(readFileSync(file)), `${line} overwrote the user's existing export`)
    exports.push({ format, file: relative(world.workspace, file), bytes: original.length,
      sha256: createHash('sha256').update(original).digest('hex'), repeat: second.result, preservedExisting: true })
  }
  return exports
}

async function exerciseSharedScopes(host, world) {
  const { sessionId: root } = await host.rpc('session/create', { request: { cwd: world.workspace, agentPreset: captain } })
  const prompt = message => host.rpc('session/prompt', { request: { sessionId: root, requestId: randomUUID(),
    mode: 'queue', content: [{ type: 'text', text: message }] } })
  await prompt('QA_SHARED_ROOT')
  assert.equal(JSON.parse(await result(world, root, 'capy_notes', 1)).note, 'captain-private-marker')
  const { accepted, rejected } = JSON.parse(await result(world, root, 'capy_dispatch'))
  assert.deepEqual(accepted.map(row => row.key), writers)
  assert.deepEqual(rejected.map(row => row.key), ['overlap'])
  assert.match(rejected[0].reason, /writer/)
  const { reason } = JSON.parse(await result(world, root, 'capy_wait'))
  assert.ok(['input', 'settled'].includes(reason), `unexpected wake reason: ${reason}`)
  for (const { key, childId } of accepted) {
    await result(world, childId, 'write')
    assert.match(await result(world, childId, 'write', 1, true), /scope/i)
    await result(world, childId, 'capy_report')
    await settled(host, world, root, childId)
    const rows = trace(world).filter(row => row.id === childId)
    const tools = rows.find(row => row.kind === 'request').tools
    assert.ok(tools.includes('write') && !tools.some(t => ['bash', 'pwsh', 'capy_notes'].includes(t)))
    const briefs = JSON.stringify(rows.filter(row => row.type === 'user/message'))
    assert.match(briefs, /shared-rule-marker/)
    assert.doesNotMatch(briefs, /captain-private-marker/)
    assert.equal(readFileSync(join(world.workspace, `${key}.txt`), 'utf8'), key)
  }
  assert.ok(!existsSync(join(world.workspace, forbidden)))
  await prompt('QA_SHARED_ACCEPT')
  for (const [i, key] of writers.entries()) {
    const review = JSON.parse(await result(world, root, 'capy_review', i))
    assert.equal(review.key, key)
    assert.equal(review.accepted, true)
  }
  console.log(`Passed notes isolation, two concurrent scoped writers, rejected overlap, wait (${reason}) and reviews`)
  return { root, reason, writers }
}

export async function exercise(host, world, evidence, checkExport = false) {
  for (const id of [captain, crew, leaf]) {
    const row = evidence.roster.find(candidate => candidate.id === id)
    assert.ok(row && !row.broken, `preset ${id}: ${row?.broken ?? 'missing'}`)
    assert.ok(!row.isDefault)
  }
  const { sessionId: rootId, agentPreset } = await host.rpc('session/create', { request: { cwd: world.workspace, agentPreset: captain } })
  assert.equal(agentPreset, captain)
  const commands = await host.rpc('commands/list', { agentId: rootId })
  assert.ok(commands.some(command => command.name === 'capy'))
  const command = line => host.rpc('commands/execute', { agentId: rootId, line, submittedAttachments: [] })
  const execute = async line => {
    const r = await command(line)
    assert.equal(r?.result.kind, 'success', `${line}: ${r?.result.text}`)
    return r.result.text
  }
  const before = await execute('/capy status')
  const bareStart = (await host.rpc('commands/execute', { agentId: rootId, line: '/capy start', submittedAttachments: [] }))?.result
  const start = await execute('/capy start QA_ROOT_DISPATCH')
  const prompt = async message => {
    const r = await host.rpc('session/prompt', { request: { sessionId: rootId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: message }] } })
    assert.ok(r.accepted)
  }
  const requestFor = (preset, parent) => until(`real ${preset} under ${parent}`, () => {
    const rows = trace(world)
    return rows.find(row => row.kind === 'request' && row.preset === preset && rows.some(e => e.id === row.id && e.parent === parent))
  })
  await result(world, rootId, 'capy_dispatch')
  const firstCrew = await requestFor(crew, rootId)
  const crewId = firstCrew.id
  await result(world, crewId, 'write')
  assert.equal(readFileSync(join(world.workspace, product), 'utf8'), marker)
  const checkoutDenial = await result(world, crewId, 'write', 1, true)
  assert.match(checkoutDenial, /Capy|checkout/i)
  assert.equal(existsSync(join(world.root, 'outside-assignment.txt')), false)
  await result(world, crewId, 'capy_report')
  await settled(host, world, rootId, crewId)
  const originalTurns = trace(world).filter(row => row.id === crewId && row.type === 'turn/end').length
  await prompt('QA_ROOT_REVISIT')
  await result(world, rootId, 'capy_revisit')
  await result(world, crewId, 'capy_dispatch')
  const auditor = await requestFor(leaf, crewId)
  const leafId = auditor.id
  assert.ok((await result(world, leafId, 'read')).includes(marker.trim()), 'read-only leaf saw the actual Crew file')
  const writeDenial = await result(world, leafId, 'write', 0, true)
  assert.equal(existsSync(join(world.workspace, forbidden)), false)
  const delegateDenial = await result(world, leafId, 'capy_dispatch', 0, true)
  await result(world, leafId, 'capy_report')
  await settled(host, world, crewId, leafId)
  // The cold path is a regression check: human continuation must allow review of an existing direct child
  // without a new Captain grant, write permission, or new delegation rights.
  await settled(host, world, rootId, crewId)
  const continuation = await host.rpc('subagents/prompt', { request: { requestId: randomUUID(), childSessionId: crewId,
    delivery: 'queue', content: [{ type: 'text', text: 'QA_CREW_REVIEW: check and accept the completed child audit.' }] } })
  assert.ok(continuation.messageId)
  const leafReview = JSON.parse(await result(world, crewId, 'capy_review'))
  assert.ok(leafReview.accepted && leafReview.proof.some(p => p.tool === 'read' && p.ok))
  await result(world, crewId, 'capy_report', 1)
  await settled(host, world, rootId, crewId)
  await prompt('QA_ROOT_ACCEPT')
  const crewReview = JSON.parse(await result(world, rootId, 'capy_review'))
  assert.ok(crewReview.accepted && crewReview.proof.some(p => p.tool === 'read' && p.ok))
  const status = JSON.parse(await result(world, rootId, 'capy_status'))
  const after = await execute('/capy status')
  assert.deepEqual(JSON.parse(after).tasks, status.tasks)
  assert.deepEqual(status.tasks.map(t => [t.key, t.phase, t.childId]), [[crewKey, 'done', crewId], [leafKey, 'done', leafId]])
  const rows = trace(world)
  for (const id of [rootId, crewId, leafId]) assert.ok(rows.find(row => row.kind === 'request' && row.id === id)?.roleModule, `Loader mounted ./roles for ${id}`)
  const captainTools = rows.find(row => row.kind === 'request' && row.id === rootId).tools
  const coldCrewTools = rows.findLast(row => row.kind === 'request' && row.id === crewId).tools
  assert.ok(captainTools.includes('capy_dispatch') && !captainTools.some(t => ['read', 'write', 'capy_report'].includes(t)))
  assert.ok(['capy_report', 'write', 'capy_dispatch'].every(t => firstCrew.tools.includes(t)))
  assert.ok(auditor.tools.includes('capy_report') && !auditor.tools.some(t => ['write', 'pwsh', 'bash', 'capy_review', 'capy_dispatch'].includes(t)))
  assert.ok(coldCrewTools.includes('capy_review') && !coldCrewTools.some(t => ['write', 'edit', 'capy_dispatch'].includes(t)))
  const ids = new Set(rows.filter(row => row.kind === 'request' && row.preset === crew).map(row => row.id))
  assert.deepEqual([...ids], [crewId], 'revisit and the UI follow-up did not spawn replacement Crews')
  const [crewHeader, ...crewEvents] = readDurable(world.home, crewId)
  const [leafHeader] = readDurable(world.home, leafId)
  assert.deepEqual([crewHeader.parentSession, crewHeader.agentPreset, crewHeader.delegationDepth], [rootId, crew, 1])
  assert.deepEqual([leafHeader.parentSession, leafHeader.agentPreset, leafHeader.delegationDepth], [crewId, leaf, 2])
  assert.ok(crewEvents.filter(row => row.type === 'turn/end').length > originalTurns)
  assert.ok(crewEvents.some(row => row.type === 'user/message' && JSON.stringify(row.data).includes('QA_CREW_RETURN')))
  const exports = checkExport ? await checkExports(world, command) : undefined
  const sharedScopes = await exerciseSharedScopes(host, world)
  return { rootId, crewId, leafId, exports, sharedScopes, captainTools, crewTools: firstCrew.tools, leafTools: auditor.tools,
    commandBefore: before, bareStart, start, commandAfter: after, product: join(world.workspace, product), nativeParentNotice: notice(rows, rootId, crewId).data.source,
    crewTurns: crewEvents.filter(row => row.type === 'turn/end').length, coldCrewTools, reviewMode: 'cold-existing-child',
    leafNotice: notice(rows, crewId, leafId).data.source, leafReview, crewReview, status, checkoutDenial, writeDenial, delegateDenial }
}
