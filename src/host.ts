import { Coordinator } from './dispatch.js'
import { Ledger, domainSpec } from './state.js'

export const name = 'capy-host'
export const inject = [
  'agents',
  'subagents',
  'agentPresets',
  'agentTeams',
  'workingDirectory',
  'storageDomain',
]
export async function apply(ctx: any, config: { maxDepth?: number } = {}) {
  const maxDepth = config.maxDepth ?? 3
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 8)
    throw new Error('capy maxDepth must be an integer from 1 to 8')
  const domain = await ctx.storageDomain.open(domainSpec)
  const coordinator = new Coordinator(ctx, new Ledger(domain.table('roots')), maxDepth)
  ctx.effect(function* () {
    yield ctx.effect(() => async () => {
      try {
        await coordinator.close()
      } finally {
        await domain.close()
      }
    })
    yield ctx.provide('capy', {
      access: coordinator.access.bind(coordinator),
      catalogAccess: coordinator.catalogAccess.bind(coordinator),
      ready: coordinator.ready.bind(coordinator),
      authorizeWrite: coordinator.authorizeWrite.bind(coordinator),
      run: coordinator.run.bind(coordinator),
    })
    yield ctx.on('subagent/start', (info: any) => coordinator.onStart(info))
    yield ctx.on('subagent/end', (info: any) => coordinator.onEnd(info))
  }, 'capy coordination')
}
