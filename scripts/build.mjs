import { stripTypeScriptTypes } from 'node:module'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'

const src = new URL('../src/', import.meta.url)
const lib = new URL('../lib/', import.meta.url)
await mkdir(lib, { recursive: true })
for (const name of (await readdir(src)).filter((s) => s.endsWith('.ts')).sort()) {
  const source = await readFile(new URL(name, src), 'utf8')
  await writeFile(
    new URL(name.replace(/\.ts$/, '.js'), lib),
    stripTypeScriptTypes(source, { mode: 'strip' }),
    'utf8',
  )
}
