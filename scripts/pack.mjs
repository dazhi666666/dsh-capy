import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist')
mkdirSync(dist, { recursive: true })
const [pkg] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath,
  'pack', '--pack-destination', dist, '--offline', '--ignore-scripts', '--json',
], { cwd: root, encoding: 'utf8' }))
if (pkg.bundled?.length !== 1 || pkg.bundled[0] !== 'zod') throw Error('Expected only Zod as a bundled dependency')
const archive = join(dist, pkg.filename)
console.log(archive)
console.log('SHA-256:', createHash('sha256').update(readFileSync(archive)).digest('hex'))
