// Windows rc.5: drive the installed application's unmodified main, preload, renderer and private Host.
// The temporary Electron shell selects dev-mode paths so Desktop cannot register the user's dsh:// handler or self-update.
// Node desktop-ui.mjs --desktop <installation> --playwright <playwright package directory> [--package <tgz or directory>]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isolatedEnvironment, prepareWorld, trace, until } from './host.mjs'
import { plan } from './scenario.mjs'

const { values } = parseArgs({ options: { desktop: { type: 'string' }, playwright: { type: 'string' }, package: { type: 'string' } } })
assert.equal(process.platform, 'win32')
const installed = resolve(values.desktop)
const { chromium } = createRequire(join(resolve(values.playwright), 'package.json'))(resolve(values.playwright))
const world = prepareWorld('desktop', values.package, [{ on: 'CAPY_QA_UI', reply: 'CAPY_QA_UI_OK' }, ...plan])
console.log(`Isolated Desktop window: ${world.root}`)
const shell = join(world.root, 'shell')
const boot = join(shell, 'resources', 'app')
const userData = join(world.root, 'electron-user-data')
mkdirSync(boot, { recursive: true })
mkdirSync(userData)
const executable = join(shell, 'electron.exe')
copyFileSync(join(installed, 'DeepSeek Harness.exe'), executable)
for (const name of ['chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll',
  'icudtl.dat', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'locales']) {
  cpSync(join(installed, name), join(shell, name), { recursive: true })
}
const archive = join(installed, 'resources', 'app.asar')
writeFileSync(join(boot, 'package.json'), JSON.stringify({ name: 'capy-isolated-desktop', main: 'boot.cjs' }))
writeFileSync(join(boot, 'boot.cjs'), `
const { app } = require('electron');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { mkdirSync, writeFileSync } = require('node:fs');
const base = process.env.CAPY_FIXTURE_DIR;
if (app.isPackaged || !base || app.getPath('userData') !== ${JSON.stringify(userData)}) throw Error('Desktop isolation not active');
for (const key of ['home','appData','sessionData','temp','crashDumps','documents','logs']) {
 const dir=join(base, 'electron-'+key); mkdirSync(dir,{recursive:true}); app.setPath(key,dir);
}
app.setAppPath(${JSON.stringify(archive)});
const version = require(${JSON.stringify(join(archive, 'package.json'))}).version;
app.setVersion(version);
process.on('message', (m) => { if (m?.type==='capy-fixture-close') app.exit(0) });
writeFileSync(join(base,'window-runtime.json'),JSON.stringify({appPath:app.getAppPath(),userData:app.getPath('userData'),version,node:process.versions.node,electron:process.versions.electron,packaged:app.isPackaged}));
import(pathToFileURL(${JSON.stringify(join(archive, 'lib', 'main.js'))}).href).catch(e=>{console.error(e);app.exit(1)});
`)
const env = { ...isolatedEnvironment(world, executable), DSH_DESKTOP_DSH_DIR: join(archive, 'dsh'),
  DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(installed, 'resources', 'runtime', 'primary-runtime'),
  DSH_DESKTOP_PNPM_ENTRY: join(installed, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'),
  DSH_DESKTOP_OPEN_DEVTOOLS: '0', DSH_DESKTOP_DIAGNOSTIC_FILE: join(world.root, 'main-error.txt') }
const child = spawn(executable, [`--user-data-dir=${userData}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  '--disable-background-networking', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', '--lang=en-US'],
{ cwd: world.workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
let socket, diagnostic = '', browser, page
const observe = chunk => {
  const text = chunk.toString()
  socket ??= text.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/u)?.[1]
  diagnostic = (diagnostic + text.replace(/(?:https?|wss?):\/\/[^\s\x1b]+/gu, '[URL]')).slice(-3500)
}
child.stdout.on('data', observe)
child.stderr.on('data', observe)
try {
  await until('the owned Electron debugging endpoint', () => {
    if (child.exitCode !== null) throw new Error(`Desktop exit ${child.exitCode}: ${diagnostic}`)
    return socket
  }, 25000)
  browser = await chromium.connectOverCDP(socket)
  const pages = () => browser.contexts().flatMap(context => context.pages())
  await until('an isolated welcome or application window', async () => {
    const welcome = pages().find(p => p.url().includes('/welcome.html'))
    if (welcome) {
      const skip = welcome.getByRole('button', { name: /skip|continue without|跳过|暂不|稍后/i }).first()
      if (await skip.isVisible()) await skip.click()
      else {
        const localSetup = welcome.getByRole('button', { name: /add api key|添加 API Key/i })
        if (await localSetup.isVisible()) await localSetup.click()
      }
      return false
    }
    page = pages().find(p => p.url().startsWith('dsh-app://app/'))
    return page && await page.locator('[data-composer-input]').count()
  }, 35000)
  const meta = JSON.parse(readFileSync(join(world.root, 'window-runtime.json'), 'utf8'))
  assert.equal(meta.appPath, archive)
  const calls = []
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname
    if (['/api/commands/list', '/api/commands/execute', '/api/session/prompt'].includes(pathname)) calls.push(pathname)
  })
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  if (!await composer.isVisible()) {
    const choose = page.getByRole('button', { name: /请选择模型|选择模型|select model/i }).last()
    await choose.click({ timeout: 6000 })
    const model = page.getByText('Local scripted fixture', { exact: true }).first()
    if (!await model.isVisible()) {
      const submenu = page.getByRole('menuitem', { name: /^(模型|Model)/i }).first()
      if (await submenu.isVisible()) await submenu.click()
    }
    await model.click({ timeout: 6000 })
  }
  await composer.waitFor({ timeout: 8000 })
  if (!values.package) {
    await composer.fill('CAPY_QA_UI')
    await composer.press('Enter')
    await page.getByText('CAPY_QA_UI_OK', { exact: true }).first().waitFor({ timeout: 15000 })
    assert.ok(calls.includes('/api/session/prompt'))
  } else {
    // Genuine preset picker + scoped command suggestion + composer submission. No direct IPC or synthetic events.
    const choosePreset = page.getByRole('button', { name: /标准模式|Standard/i }).first()
    await choosePreset.click()
    await page.getByText('Capy Captain', { exact: true }).last().click({ timeout: 8000 })
    await page.getByRole('button', { name: /Capy Captain/i }).first().waitFor({ timeout: 5000 })
    // The blank-Session hero does not render command flow nodes. Enter a real scripted turn before exercising the command.
    await composer.fill('CAPY_QA_UI')
    await composer.press('Enter')
    await page.getByText('CAPY_QA_UI_OK', { exact: true }).first().waitFor({ timeout: 15000 })
    const submit = async args => {
      await composer.click()
      await page.keyboard.type('/capy')
      const suggestion = page.getByRole('option').filter({ hasText: /capy/i }).first()
      await suggestion.waitFor({ timeout: 10000 })
      await suggestion.click()
      await page.keyboard.type(args)
      const rpc = page.waitForResponse(r => new URL(r.url()).pathname === '/api/commands/execute', { timeout: 12000 })
      await page.keyboard.press('Enter')
      const response = await rpc
      assert.equal(response.request().postDataJSON().payload.args.line, `/capy ${args}`)
      const receipt = (await response.json()).result
      assert.equal(receipt.ok, true)
      assert.equal(receipt.value.result.kind, 'success', receipt.value.result.text)
      return JSON.parse(receipt.value.result.text)
    }
    const start = await submit('start QA_ROOT_DISPATCH')
    assert.ok(start.active && start.rootId)
    await until('a real Crew report and a native notice in the Desktop Captain', () => trace(world).some(row =>
      row.id === start.rootId && row.type === 'user/message' && row.data.source.kind === 'subagent-settled'))
    const status = await submit('status')
    assert.equal(status.rootId, start.rootId)
    assert.ok(status.tasks.some(t => t.key === 'crew-check' && t.phase === 'review'))
    await page.getByText(JSON.stringify(status).slice(0, 25), { exact: false }).first().waitFor({ timeout: 5000 })
    assert.ok(calls.includes('/api/commands/list'))
    writeFileSync(join(world.root, 'desktop-command.json'), JSON.stringify({ calls, start, status, artifact: world.artifact, ...meta }, null, 2))
  }
  await page.screenshot({ path: join(world.root, 'desktop-window.png') })
  console.log(`Desktop UI ${meta.version} Electron ${meta.electron}: ${page.url().split('?')[0]}; screenshot desktop-window.png`)
} catch (error) {
  console.error(diagnostic)
  if (browser) for (const p of browser.contexts().flatMap(c => c.pages())) {
    console.error('window', p.url().split('?')[0], (await p.locator('body').innerText({ timeout: 1200 }).catch(() => '')).slice(0, 700))
  }
  throw error
} finally {
  if (child.connected) child.send({ type: 'capy-fixture-close' }, () => {})
  try { await until('owned shell exit', () => child.exitCode !== null || child.signalCode !== null, 4000) } catch { child.kill() }
  await browser?.close().catch(() => {})
  rmSync(shell, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
