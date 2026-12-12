/** Usage: node tests/host.mjs <path to @deepseek-ai/dsh/lib/bin.js> */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

const cli = path.resolve(process.argv[2])
const desktop = cli.toLowerCase().endsWith('.exe')
const launcher = desktop ? cli : process.execPath
const prefix = desktop
  ? ['--expose-internals', path.join(path.dirname(cli), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')]
  : [cli]
const plugin = fileURLToPath(new URL('../capy', import.meta.url))
const packagePath = process.argv[3] ? path.resolve(process.argv[3]) : plugin
const fixture = new URL('./host-fixture.mjs', import.meta.url).href
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-dsh-'))
const cwd = path.join(dir, 'project')
fs.mkdirSync(cwd)
fs.writeFileSync(path.join(cwd, 'input.txt'), 'CAPY_INPUT')
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(DEEPSEEK_|DSH_)/iu.test(key)) delete env[key]
Object.assign(env, {
  DSH_HOME: path.join(dir, 'home'), DEEPSEEK_API_KEY: ['fixture', 'offline'].join('-'),
  DEEPSEEK_BASE_URL: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1',
})
if (desktop) env.ELECTRON_RUN_AS_NODE = '1'
function dsh(...args) {
  const r = spawnSync(launcher, [...prefix, ...args], { cwd, env, timeout: 45000, encoding: 'utf8', maxBuffer: 8e6 })
  if (r.error) throw r.error
  if (r.status !== 0 || r.stderr.includes('FIXTURE_ERROR')) throw new Error(`${r.stderr.slice(-5000)}\n${r.stdout.slice(-1100)}`)
  if (r.stderr.includes('TOOLS')) console.log(r.stderr.slice(-2200))
  return r.stdout
}
const patch = path.join(dir, 'offline.yml')
const version = dsh('--version').trim()
const registry = version === '0.2.2-rc.5' ? "    - id: agent-preset-registry\n      name: '@deepseek-ai/dsh-agent-preset-registry'\n      config:\n        default: capy\n" : ''
fs.writeFileSync(patch, `- insert:\n${registry}    - id: capy-host-fixture\n      name: '${fixture.replaceAll("'", "''")}'\n`)
console.log('DSH', version, dir)
for (const profile of ['web', 'headless']) {
  dsh('plugin', '--profile', profile, 'add', '--offline', '--ignore-scripts', packagePath)
  const composition = dsh(profile, '--dump-config')
  assert.match(composition, /id: preset-capy/)
  if (profile === 'web') assert.match(composition, /default: standard/)
}
if (desktop) {
  // Use the same disposable initialization as DSH's apps/desktop/scripts/smoke-runtime.ts.
  const runtime = pathToFileURL(path.join(path.dirname(cli), 'resources/app.asar/dsh') + path.sep).href
  const desktopProfile = path.join(env.DSH_HOME, 'profiles', 'desktop')
  const init = spawnSync(launcher, ['--expose-internals', '--input-type=module', '-e', `
    const [runtime, profile] = process.argv.slice(1)
    const { initProfile } = await import(new URL('node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', runtime))
    const { PROFILE_TEMPLATES } = await import(new URL('node_modules/@deepseek-ai/dsh-official-bundles/lib/index.js', runtime))
    initProfile(profile, [...PROFILE_TEMPLATES.web.bundles, '@deepseek-ai/dsh-desktop-host'])
  `, runtime, desktopProfile], { cwd, env, timeout: 15000, encoding: 'utf8' })
  assert.equal(init.status, 0, init.stderr)
  dsh('plugin', '--profile', 'desktop', 'add', `file:${packagePath}`, '--offline', '--ignore-scripts')
  const saved = JSON.parse(fs.readFileSync(path.join(desktopProfile, 'package.json'), 'utf8'))
  assert.ok(saved.dsh.profile.bundles.includes('@local/dsh-capy'))
  const installed = path.join(desktopProfile, 'node_modules', '@local', 'dsh-capy')
  for (const file of ['cordis.patch.yml', 'index.js', 'icon.svg', 'locale/en.json', 'locale/zh.json']) {
    assert.deepEqual(fs.readFileSync(path.join(installed, file)), fs.readFileSync(path.join(plugin, file)))
  }
  dsh('plugin', '--profile', 'desktop', 'remove', '@local/dsh-capy')
  assert.ok(!fs.existsSync(path.join(installed, 'index.js')))
  assert.ok(!JSON.parse(fs.readFileSync(path.join(desktopProfile, 'package.json'), 'utf8')).dsh.profile.bundles.includes('@local/dsh-capy'))
  console.log('CAPY_DESKTOP_INSTALL_REMOVE_PASS')
}
const result = dsh('headless', '--patch', patch, 'Offline test')
assert.match(result, /CAPY_HOST_PASS/)
assert.equal(fs.readFileSync(path.join(cwd, 'result.txt'), 'utf8'), 'CAPY_OUTPUT')
assert.equal(fs.existsSync(path.join(cwd, 'outside.txt')), false)
console.log(result.trim())
env.CAPY_TEST_PLAIN = '1'
assert.match(dsh('headless', '--patch', patch, 'Plain session'), /CAPY_PLAIN_PASS/)
console.log('CAPY_PLAIN_PASS')
// Keep failed runs for diagnosis. Successful runs own only this fresh, per-invocation home.
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
