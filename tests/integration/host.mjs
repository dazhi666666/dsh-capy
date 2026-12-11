import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const fixturePackage = '@local/capy-integration-provider'
const pluginPackage = '@local/dsh-capy'
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2))

function stagePackage(source, target) {
  mkdirSync(target, { recursive: true })
  if (statSync(source).isDirectory()) {
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
    const files = new Set(['package.json', 'lib', ...[manifest.dsh.bundle.patch].flat(), ...(manifest.files ?? [])])
    const bundled = manifest.bundleDependencies ?? manifest.bundledDependencies ?? []
    for (const name of bundled === true ? Object.keys(manifest.dependencies ?? {}) : bundled) {
      assert.ok(!Object.hasOwn(manifest.peerDependencies ?? {}, name), `peer is incorrectly bundled: ${name}`)
      cpSync(join(source, 'node_modules', name), join(target, 'node_modules', name), { recursive: true })
    }
    for (const pattern of files) {
      for (const relative of globSync(pattern.replace(/^\.\//u, ''), { cwd: source, exclude: ['node_modules/**', 'tests/**'] })) {
        assert.ok(!relative.startsWith('..') && !relative.includes(':'))
        cpSync(join(source, relative), join(target, relative), { recursive: true })
      }
    }
  } else {
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
    execFileSync(tar, ['-xf', resolve(source), '--strip-components', '1', '-C', target])
  }
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
  assert.equal(manifest.name, pluginPackage)
  return { name: manifest.name, version: manifest.version, source: resolve(source),
    ...(statSync(source).isFile() && { sha256: createHash('sha256').update(readFileSync(source)).digest('hex') }) }
}

export function prepareWorld(profileName, source, plan) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-capy-run-'))
  const home = join(root, 'dsh-home')
  const profile = join(home, 'profiles', profileName)
  const workspace = join(root, 'workspace')
  const fixture = join(profile, 'node_modules', fixturePackage)
  for (const path of [workspace, fixture, 'user', 'roaming', 'local', 'temp', 'documents'].map(p => resolve(root, p))) {
    mkdirSync(path, { recursive: true })
  }
  json(join(root, 'plan.json'), plan)
  writeFileSync(join(root, 'trace.jsonl'), '')
  cpSync(new URL('scripted-provider.mjs', import.meta.url), join(fixture, 'index.mjs'))
  json(join(fixture, 'package.json'), { name: fixturePackage, version: '1.0.0', type: 'module',
    exports: { '.': './index.mjs', './package.json': './package.json' }, peerDependencies: { '@deepseek-ai/dsh-llm': '*' } })
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  const dependencies = { [fixturePackage]: '1.0.0' }
  let artifact
  if (source) {
    artifact = stagePackage(resolve(source), join(profile, 'node_modules', pluginPackage))
    bundles.push(pluginPackage)
    dependencies[pluginPackage] = artifact.version
  }
  json(join(profile, 'package.json'), { name: `dsh-profile-${profileName}`, private: true, dependencies, dsh: { profile: { bundles } } })
  // Match the shipped profile's default selection. Only the model route and machine-specific inputs are replaced.
  const patches = [
    ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm', 'session-telemetry-otel',
      'desktop-product-telemetry', 'product-analytics', 'hmr', 'open-in-app', 'ui-open-in-app'].map(id => ({ id, disabled: true })),
    { id: 'session-log-deepseek', config: { enabled: false } },
    { id: 'agent-default-model', config: { provider: 'capy-integration', model: 'fixture' } },
    { id: 'workspace-controller', config: { documentsDirectory: join(root, 'documents') } },
    { id: 'ui-plugin-manager', config: { registryProbeEnabled: false } },
    { insert: [{ id: 'capy-integration-provider', name: fixturePackage }] },
  ]
  json(join(profile, 'cordis.patch.yml'), patches)
  return { root, home, profile, workspace, artifact }
}

export function isolatedEnvironment(world, executable) {
  const env = {}
  for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  const bins = [dirname(executable)]
  if (process.platform === 'win32') bins.push(join(env.SystemRoot, 'System32'), join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0'))
  else bins.push('/usr/bin', '/bin')
  return { ...env, PATH: bins.join(delimiter), HOME: join(world.root, 'user'), USERPROFILE: join(world.root, 'user'),
    APPDATA: join(world.root, 'roaming'), LOCALAPPDATA: join(world.root, 'local'), TEMP: join(world.root, 'temp'), TMP: join(world.root, 'temp'),
    DSH_HOME: world.home, CAPY_FIXTURE_DIR: world.root, DSH_TELEMETRY_DISABLED: '1', NO_COLOR: '1', CI: 'true' }
}

function sanitize(line) {
  return line.replace(/https?:\/\/[^\s\x1b]+/gu, '[URL]').replace(/((?:token|secret|cookie)\s*[=:]\s*)[^\s,]+/giu, '$1[redacted]')
}

export async function launchHost(options, world) {
  const desktop = options.desktop !== undefined
  const executable = desktop ? join(resolve(options.desktop), 'DeepSeek Harness.exe') : resolve(options.node ?? process.execPath)
  const env = isolatedEnvironment(world, executable)
  let args
  if (desktop) {
    env.ELECTRON_RUN_AS_NODE = '1'
    const resources = join(resolve(options.desktop), 'resources')
    const runtime = join(resources, 'app.asar', 'dsh')
    args = ['--expose-internals', join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js'), runtime, world.profile,
      join(resources, 'runtime', 'primary-runtime')]
  } else {
    args = ['--expose-internals', join(resolve(options.cli), 'lib', 'bin.js'), '--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', '0']
  }
  const child = spawn(executable, args, { cwd: desktop ? world.profile : world.workspace, env, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', ...(desktop ? ['ipc'] : [])] })
  let diagnostic = ''
  let url
  let failure
  const consume = chunk => {
    const text = chunk.toString()
    if (!desktop) url ??= text.match(/https?:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]*[?&]token=[^\s\x1b]+/u)?.[0]
    diagnostic = (diagnostic + sanitize(text)).slice(-12000)
  }
  child.stdout.on('data', consume)
  child.stderr.on('data', consume)
  child.on('error', error => { failure = error })
  child.on('message', message => {
    if (message.type === 'ready') url = message.url
    if (message.type === 'fatal') failure = new Error(sanitize(message.diagnostic ?? message.message))
  })
  const exited = new Promise(resolveExit => child.once('close', (code, signal) => resolveExit({ code, signal })))
  async function close() {
    if (child.exitCode !== null || child.signalCode !== null) return
    if (desktop && child.connected) child.send({ type: 'shutdown' }, () => {})
    else child.kill('SIGTERM')
    const timeout = AbortSignal.timeout(5000)
    await Promise.race([exited, new Promise(resolveTimeout => timeout.addEventListener('abort', resolveTimeout, { once: true }))])
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited }
  }
  try {
    const deadline = Date.now() + 60000
    while (!url) {
      if (failure) throw failure
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > deadline) throw new Error(`Host startup failed\n${diagnostic}`)
      await delay(80)
    }
    const endpoint = new URL(url)
    assert.equal(endpoint.hostname, '127.0.0.1')
    const login = await fetch(endpoint, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
    assert.equal(login.status, 303, 'isolated Host login exchange')
    const cookie = login.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie, 'Host issued the fixture client cookie')
    const origin = endpoint.origin
    async function rpc(method, args = {}) {
      const rpcId = crypto.randomUUID()
      const response = await fetch(new URL(`/api/${method}`, origin), {
        method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, signal: AbortSignal.timeout(24000),
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
      })
      assert.equal(response.status, 200, `${method} HTTP status`)
      const body = await response.json()
      assert.equal(body.rpcId, rpcId)
      if (!body.result.ok) throw new Error(`${method}: ${JSON.stringify(body.result.error)}`)
      return body.result.value
    }
    return { rpc, close, diagnostic: () => diagnostic }
  } catch (error) { await close(); throw error }
}

export function trace(world) {
  const content = readFileSync(join(world.root, 'trace.jsonl'), 'utf8')
  // A writer may still be appending the last row while this process is polling.
  return content.slice(0, content.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
}

export async function until(description, check, timeout = 18000) {
  const deadline = Date.now() + timeout
  do {
    const value = await check()
    if (value) return value
    await delay(80)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}
