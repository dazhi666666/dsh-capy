// node run.mjs --desktop "D:\DeepSeek Harness 桌面版" --package <release.tgz> --check-export
// node run.mjs --node <matching-node> --cli <installed-@deepseek-ai/dsh-directory> --package <release.tgz> --check-export
// Without --package, run only a clean control. --package also accepts a built directory; no install/build scripts run.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launchHost, prepareWorld, trace, until } from './host.mjs'
import { exercise, plan } from './scenario.mjs'

const { values: options } = parseArgs({ options: { desktop: { type: 'string' }, cli: { type: 'string' },
  node: { type: 'string' }, package: { type: 'string' }, 'check-export': { type: 'boolean' } } })
assert.ok(Boolean(options.desktop) !== Boolean(options.cli), 'Specify one --desktop installation or one --cli package directory')
const profile = options.desktop ? 'desktop' : 'web'
const control = { on: 'CAPY_QA_DEFAULT', reply: 'Fixture default turn completed.' }

async function run(source, baseline) {
  const world = prepareWorld(profile, source, [control, ...plan])
  const label = source ? 'candidate' : 'control'
  console.log(`${label} ${profile} ${world.root}`)
  const host = await launchHost(options, world)
  try {
    const roster = (await host.rpc('agentPresets/list')).presets
    const defaultId = roster.find(row => row.isDefault)?.id
    assert.ok(defaultId, 'the shipped profile selects a default')
    const session = await host.rpc('session/create', { request: { cwd: world.workspace } })
    assert.equal(session.agentPreset, defaultId)
    const id = session.sessionId
    const commands = await host.rpc('commands/list', { agentId: id })
    await host.rpc('session/prompt', { request: { sessionId: id, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: control.on }] } })
    await until('the scripted default turn to finish', () => trace(world).find(row => row.id === id && row.type === 'turn/end'))
    const events = trace(world).filter(row => row.id === id)
    assert.ok(events.some(row => row.type === 'assistant/message' && row.data.message.content.some(part => part.text === control.reply)), 'scripted reply reached the real Session')
    const request = events.find(row => row.kind === 'request')
    assert.equal(request.provider, 'capy-integration')
    assert.equal(request.preset, defaultId)
    assert.equal(request.roleModule, false, 'Capy role module leaked into default')
    assert.equal(request.capySystem, false, 'Capy-specific instructions leaked into default')
    const loader = trace(world).find(row => row.kind === 'loader')
    assert.equal(loader.profile, profile)
    const evidence = { profile, loader, executable: options.desktop ? join(resolve(options.desktop), 'DeepSeek Harness.exe') : resolve(options.node ?? process.execPath),
      artifact: world.artifact, defaultId, defaultSession: id, tools: request.tools, commands: commands.map(row => row.name), roster }
    console.log(`${label} ${loader.runtimeVersion} Node ${loader.node} ${defaultId}: ${request.tools.length} model tools, ${commands.length} Host commands, ${roster.length} presets`)
    if (source) {
      assert.equal(evidence.defaultId, baseline.defaultId)
      assert.deepEqual(evidence.tools, baseline.tools, 'ordinary default model tool catalog changed')
      assert.deepEqual(evidence.commands, baseline.commands, 'ordinary default command catalog changed')
      writeFileSync(join(world.root, 'preflight.json'), JSON.stringify(evidence, null, 2))
      assert.ok(loader.bundles.includes('@local/dsh-capy'))
      assert.ok(loader.loader.some(entry => entry.name === '@local/dsh-capy/host' && entry.state === 2), 'package Host row activated in the real Loader')
      for (const name of ['@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-llm']) assert.ok(loader.peers[name]?.sameInstance, `Host peer ${name}`)
      evidence.scenario = await exercise(host, world, evidence, options['check-export'])
      console.log(`Passed Captain ${evidence.scenario.rootId} / Crew ${evidence.scenario.crewId} / Subagent ${evidence.scenario.leafId}`)
    }
    writeFileSync(join(world.root, 'result.json'), JSON.stringify(evidence, null, 2))
    return evidence
  } catch (error) {
    console.error(host.diagnostic())
    throw error
  } finally { await host.close() }
}

const baseline = await run()
if (options.package) await run(options.package, baseline)
