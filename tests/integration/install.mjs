// Verify the actual desktop CLI can add and remove the .tgz in a fresh, offline profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isolatedEnvironment } from './host.mjs'

const [desktop, archive] = process.argv.slice(2)
assert.ok(desktop && archive, 'node tests/integration/install.mjs <desktop directory> <archive.tgz>')
const exe = resolve(desktop, 'DeepSeek Harness.exe')
const runtime = resolve(desktop, 'resources/app.asar/dsh')
const root = mkdtempSync(join(tmpdir(), 'capy-install-'))
const home = join(root, 'dsh-home')
const profile = join(home, 'profiles', 'desktop')
const env = { ...isolatedEnvironment({ root, home }, exe), ELECTRON_RUN_AS_NODE: '1' }
for (const dir of [env.USERPROFILE, env.APPDATA, env.LOCALAPPDATA, env.TEMP]) mkdirSync(dir)
const run = (...args) => execFileSync(exe, ['--expose-internals', ...args], {
  cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 60000,
})
const plugin = (...args) => run(join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),
  'plugin', '--profile', 'desktop', ...args)
const manifest = file => JSON.parse(readFileSync(file, 'utf8'))
const { name, version } = manifest(new URL('../../package.json', import.meta.url))
const installed = join(profile, 'node_modules', name)
const enabled = () => manifest(join(profile, 'package.json')).dsh.profile.bundles.includes(name)
try {
  run('--input-type=module', '-e', `
    const [runtime, profile] = process.argv.slice(1)
    const { initProfile } = await import(new URL('node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', runtime))
    const { PROFILE_TEMPLATES } = await import(new URL('node_modules/@deepseek-ai/dsh-official-bundles/lib/index.js', runtime))
    initProfile(profile, [...PROFILE_TEMPLATES.web.bundles, '@deepseek-ai/dsh-desktop-host'])
  `, pathToFileURL(runtime + '/').href, profile)
  appendFileSync(join(profile, 'pnpm-workspace.yaml'), '\noffline: true\nupdateNotifier: false\n')
  plugin('add', `file:${resolve(archive)}`, '--offline', '--ignore-scripts')
  assert.ok(enabled())
  assert.equal(manifest(join(installed, 'package.json')).version, version)
  for (const file of ['lib/roles.js', 'lib/host.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json'])
    assert.deepEqual(readFileSync(join(installed, file)), readFileSync(new URL(`../../${file}`, import.meta.url)))
  // Import from its installed location, not the source tree with developer dependencies.
  const host = await import(pathToFileURL(join(installed, 'lib/host.js')))
  assert.equal(host.name, 'capy-host')
  plugin('remove', name)
  assert.ok(!enabled() && !existsSync(join(installed, 'lib/host.js')))
  console.log(`${name} ${version}: offline desktop add, host import and removal passed`)
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
