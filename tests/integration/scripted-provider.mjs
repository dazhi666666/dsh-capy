// Loaded as a profile plugin. Only model output is scripted. DSH runs every tool and owns every Session.
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

export const name = 'capy-integration-provider'
export const inject = ['llm', 'agents', 'agentPresets']

export function apply(ctx) {
  const directory = process.env.CAPY_FIXTURE_DIR
  if (!directory) throw new Error('CAPY_FIXTURE_DIR is required')
  const record = row => appendFileSync(join(directory, 'trace.jsonl'), `${JSON.stringify(row)}\n`)
  const cursors = new Map()
  const observedAgents = new Map()
  const waitingParents = new Set()
  let inspected = false
  async function inspectLoader() {
    if (inspected) return
    inspected = true
    const profile = ctx.profileContext
    const host = createRequire(profile.installAnchor)
    const runtimeVersion = JSON.parse(readFileSync(profile.installAnchor, 'utf8')).version
    const loader = [...ctx.loader.entries()].filter(entry => entry.options.name?.startsWith('@local/dsh-capy'))
      .map(entry => ({ id: entry.options.id, name: entry.options.name, state: entry.fiber?.state }))
    const peers = {}
    if (profile.startedBundles.includes('@local/dsh-capy')) {
      const roles = createRequire(join(profile.dir, 'node_modules', '@local', 'dsh-capy', 'lib', 'roles.js'))
      for (const name of ['@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-llm']) {
        const entry = roles.resolve(name)
        const runtimeEntry = host.resolve(name)
        peers[name] = { entry, runtimeEntry, sameInstance: await import(pathToFileURL(entry)) === await import(pathToFileURL(runtimeEntry)) }
      }
    }
    record({ kind: 'loader', runtimeVersion, node: process.versions.node, electron: process.versions.electron,
      profile: profile.name, installAnchor: profile.installAnchor, bundles: profile.startedBundles, loader, peers })
  }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'tool/call' && event.data.name === 'capy_wait') waitingParents.add(session.id)
    if (['turn/start', 'turn/end', 'assistant/message', 'user/message', 'tool/call', 'tool/result',
      'agent-preset/selected', 'subagent/descriptor', 'subagent/catalog', 'command/run', 'command/done'].includes(event.type)) {
      record({ kind: 'event', id: session.id, parent: session.header.parentSession, depth: session.header.delegationDepth,
        origin: session.header.origin, seq: event.seq, type: event.type, data: event.data })
    }
  })

  class Script extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'fixture', name: 'Local scripted fixture' }] }

    async * stream(options) {
      await inspectLoader()
      const id = options.sessionId
      if (!id || options.purpose) throw new Error(`Unexpected auxiliary model request: ${options.purpose}`)
      const agent = ctx.agents.get(id)
      const preset = ctx.agentPresets.presetForSession(agent.session)
      observedAgents.set(id, { preset, parent: agent.session.header.parentSession })
      const tools = (options.tools ?? []).map(tool => tool.name).sort()
      const composition = ctx.agentPresets.inspectCompositions(agent.ctx).find(p => p.id === preset)
      const roleModule = composition?.modules.some(entry => entry.moduleName === '@local/dsh-capy/roles') ?? false
      const systemText = options.messages.filter(message => message.role === 'system').flatMap(message =>
        message.content.filter(block => block.type === 'text').map(block => block.text)).join('\n')
      const capySystem = /capy_dispatch|capy_report|Capy Captain/u.test(systemText)
      record({ kind: 'request', id, preset, tools, roleModule, capySystem, provider: options.provider, model: options.model })
      const plan = JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8'))
      let step
      for (const message of options.messages.toReversed()) {
        if (message.role !== 'user') continue
        const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
        step = plan.find(item => text.includes(item.on) && (!item.preset || item.preset === preset))
        if (step) break
      }
      const cursor = JSON.stringify([id, step?.on])
      const index = cursors.get(cursor) ?? 0
      const call = step?.calls?.[index]
      if (step?.waitForParentWait && !index) {
        // Keep both grants live until the real Captain calls capy_wait, independent of host speed.
        const deadline = Date.now() + 12000
        while (!waitingParents.has(agent.session.header.parentSession)) {
          if (Date.now() > deadline) throw new Error('Captain did not start waiting')
          await delay(20, undefined, { signal: options.signal })
        }
      }
      if (step?.waitForChild && index === step.waitIndex) {
        // Keep this scripted response open while its real direct child works. No inbox or settlement is synthesized.
        const deadline = Date.now() + 12000
        while (![...observedAgents].some(([childId, child]) => child.parent === id && child.preset === step.waitForChild && ctx.agents.get(childId) === undefined)) {
          if (Date.now() > deadline) throw new Error('Child did not reach real settlement before parent response')
          await delay(20, undefined, { signal: options.signal })
        }
      }
      if (call) {
        cursors.set(cursor, index + 1)
        const block = { type: 'tool-call', id: randomUUID(), name: call.name, arguments: JSON.stringify(call.args) }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        const reply = step?.reply ?? 'Fixture received the message.'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: reply }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
  ctx.llm.registerAdapter(['capy-integration'], new Script())
}
