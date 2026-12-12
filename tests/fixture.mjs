import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Coordinator } from '../lib/dispatch.js'
import { Ledger } from '../lib/state.js'

export const brief = (key, extra = {}) => ({
  key,
  title: key,
  goal: 'Inspect the fixture',
  acceptance: ['Return reproducible evidence'],
  mode: 'read',
  ...extra,
})
export function harness(test) {
  const directory = mkdtempSync(path.join(tmpdir(), 'capy-test-'))
  test.after(() => rmSync(directory, { recursive: true, force: true }))
  const records = new Map(),
    live = new Map(),
    sessions = new Map(),
    receipts = new Map(),
    members = new Map(),
    team = new Map(),
    board = new Map(),
    messages = []
  const table = {
    get: (k) => records.get(k),
    put: async (k, r) => records.set(k, structuredClone(r)),
    entries: () => records.entries(),
  }
  let seq = 0
  const ctx = {
    agents: live,
    agentPresets: { presetForSession: (s) => s.header.agentPreset },
    workingDirectory: { get: (s) => s.cwd },
    get: (k) => ctx[k],
    agentTeams: {
      isEnabled: (a) => team.get(a.id) === true,
      setEnabled: async (a, v) => team.set(a.id, v),
      listTasks: () => [...board.values()],
      getTask: (_, k) => board.get(k),
      createTask: async (a, b) => {
        const x = { ...b, id: `T${++seq}`, status: 'pending', revision: 1 }
        board.set(x.id, x)
        return x
      },
      updateTask: async (a, q) => {
        const x = board.get(q.taskId)
        if (!x || x.revision !== q.expectedRevision) throw Error('stale team revision')
        if (q.action === 'complete' && x.status !== 'in_progress') throw Error('not in progress')
        Object.assign(x, {
          revision: x.revision + 1,
          status: q.action === 'complete' ? 'completed' : q.action === 'reopen' ? 'pending' : 'in_progress',
          ownerId: q.action === 'reassign' ? q.owner : q.action === 'reopen' ? undefined : x.ownerId,
        })
        return x
      },
    },
    sessionQuery: {
      observeSession: async (id) => {
        const s = sessions.get(id)
        return { events: s.events, projections: { values: {} }, [Symbol.dispose]() {} }
      },
    },
    subagents: {
      limit: 8,
      rootOf: (a) => {
        if (!a || live.get(a.id) !== a) throw Error('not live')
        return a.root ?? a
      },
      capacityOf: () => ({ running: receipts.size, limit: ctx.subagents.limit }),
      listDescendants: async (id) => [...members.values()].filter((m) => m.root === id),
      startActivation: async (spec) => {
        if (receipts.size >= ctx.subagents.limit) throw Error('ACTIVATION_LIMIT_REACHED')
        const a = agent(spec.childId, spec.agentPreset, spec.cwd, spec.parent)
        const root = a.root.id
        members.set(a.id, { id: a.id, root, parentId: spec.parent.id, kind: 'child', mode: 'continuable' })
        const d = Promise.withResolvers()
        receipts.set(a.id, d)
        return {
          childId: a.id,
          name: spec.name,
          messageId: 'm-' + a.id,
          result: d.promise,
          dispose: async () => settle(a, 'aborted'),
        }
      },
      sendMessage: async (a, id, b) => {
        if (!members.has(id)) throw Error('not reachable')
        messages.push({ from: a.id, to: id, blocks: b })
        const s = sessions.get(id)
        s.add('turn/start', { turn: ++s.turn })
        live.set(id, s.agent)
        return 'message-' + messages.length
      },
      interrupt: (id) => {
        const a = live.get(id)
        if (a) settle(a, 'aborted')
      },
    },
  }
  function agent(id, preset = 'capy-captain', cwd = directory, parent) {
    const s = {
      id,
      cwd,
      header: {
        id,
        agentPreset: preset,
        ...(parent ? { origin: 'subagent', parentSession: parent.id } : {}),
      },
      turn: 1,
      events: [],
      get seq() {
        return this.events.length
      },
      add(type, data) {
        this.events.push({ seq: this.seq, type, data })
      },
      readEvents: async function (from) {
        return this.events.slice(from)
      },
    }
    s.add('turn/start', { turn: 1 })
    s.add('user/message', { source: { kind: parent ? 'subagent-message' : 'user' } })
    const a = {
      id,
      session: s,
      root: parent ? (parent.root ?? parent) : null,
      status: 'idle',
      inbox: { nextStep: [] },
      whenIdle: async () => {},
    }
    s.agent = a
    live.set(id, a)
    sessions.set(id, s)
    return a
  }
  function settle(a, reason = 'completed') {
    const d = receipts.get(a.id)
    a.session.add('turn/end', { turn: a.session.turn, reason: { kind: reason } })
    receipts.delete(a.id)
    live.delete(a.id)
    d?.resolve({ stopReason: reason })
    return Promise.resolve()
  }
  const root = agent('root'),
    c = new Coordinator(ctx, new Ledger(table))
  const drain = async () => {
    await new Promise((r) => setImmediate(r))
    await c.serial.tail
  }
  const run = (a, action, input = {}) => c.run(action, a, input)
  const dispatch = async (a, ...b) => run(a, 'dispatch', { briefs: b })
  function proof(a, tool = 'read', command, output = 'recorded by tool', ok = true) {
    const s = a.session,
      id = 'c-' + s.seq
    s.add('tool/call', { name: tool, callId: id, turn: s.turn, arguments: JSON.stringify({ command }) })
    s.add('tool/result', {
      turn: s.turn,
      message: { toolCallId: id, isError: !ok, content: [{ type: 'text', text: output }] },
    })
  }
  return {
    ctx,
    c,
    root,
    live,
    agent,
    settle,
    drain,
    run,
    dispatch,
    proof,
    records,
    members,
    board,
    messages,
    directory,
    sessions,
    table,
  }
}
