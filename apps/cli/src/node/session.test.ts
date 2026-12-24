import assert from 'node:assert/strict'
import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { linkedFilm } from '../fixtures/linked.ts'
import { tempDir } from '../fixtures/temp.ts'
import { createNodeSession, notProject } from './session.ts'

test('reading a project file keeps the child; editing one reopens it', async () => {
  const root = tempDir('session')
  cpSync(fileURLToPath(new URL('../cli/fixtures/mcp/', import.meta.url)), root, {
    recursive: true,
    filter: (f) => !/[\\/](out|\.shaderera)$/.test(f),
  })
  const session = createNodeSession(root)
  try {
    const file = join(root, 'src', 'composition.ts')
    const first = (await session.open()).child
    // what a read does on Windows once the access time is an hour old (NTFS last access): the
    // access time moves, the content and the modified time do not. macOS reports this as a
    // rename, which a move is too: it reopens there, and a read never does it.
    if (process.platform !== 'darwin') {
      utimesSync(file, new Date(), statSync(file).mtime)
      await sleep(300)
      assert.equal((await session.open()).child, first, 'a read reopened the source')
    }
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n`)
    await sleep(300)
    assert.notEqual((await session.open()).child, first, 'an edit did not reopen the source')
  } finally {
    session.close()
  }
})

test('files written just before the session opened do not reopen it; a file added after does', async () => {
  const root = tempDir('session')
  cpSync(fileURLToPath(new URL('../cli/fixtures/mcp/', import.meta.url)), root, {
    recursive: true,
    filter: (f) => !/[\\/](out|\.shaderera)$/.test(f),
  })
  // macOS reports these to the watch that starts right after (#665)
  writeFileSync(join(root, 'poster.json'), '{}')
  await sleep(5)
  const session = createNodeSession(root)
  try {
    const first = (await session.open()).child
    await sleep(300)
    assert.equal((await session.open()).child, first, 'a file written before reopened the source')
    writeFileSync(join(root, 'boxes.json'), '{}')
    await sleep(300)
    const second = (await session.open()).child
    assert.notEqual(second, first, 'an added file did not reopen the source')
    renameSync(join(root, 'poster.json'), join(root, 'moved.json'))
    await sleep(300)
    assert.notEqual((await session.open()).child, second, 'a move did not reopen the source')
  } finally {
    session.close()
  }
})

test('installs, builds, renders and driver logs do not reopen the source; the project does', () => {
  for (const file of [
    'node_modules/three/build/three.module.js',
    '.shaderera\\node\\entry.js',
    'out/film.mp4',
    'NVIDIA Corporation',
    'NVIDIA Corporation\\umdlogs',
    'versions/log.jsonl',
    '.shaderera/stage/run-1/src/composition.ts',
  ])
    assert.ok(notProject(file), file)
  for (const file of [
    'src/composition.ts',
    'shaderera.json',
    'package.json',
    'outline.ts',
    'versionsNotes.md',
  ])
    assert.ok(!notProject(file), file)
})

test('an edit to a linked file, or to one outside the project, reopens the source (#872)', async () => {
  const { base, root, colour, half } = linkedFilm()
  const session = createNodeSession(root)
  const grey = async () => {
    const { child } = await session.open()
    return { child, grey: ((await child.inspect(0)) as { grey: number }).grey }
  }
  try {
    const first = await grey()
    assert.equal(first.grey, 100)
    assert.equal((await grey()).child, first.child, 'nothing changed, and the source reopened')
    colour(180)
    const linked = await grey()
    assert.equal(linked.grey, 90)
    half('n / 3')
    const outside = await grey()
    assert.equal(outside.grey, 60)
    assert.equal((await grey()).child, outside.child, 'reopened with no edit since')

    // A file dated ahead of the clock reopens the source once, not at every call.
    const file = join(base, 'lib', 'half.ts')
    const ahead = new Date(Date.now() + 3600_000)
    utimesSync(file, ahead, ahead)
    const dated = await grey()
    assert.notEqual(dated.child, outside.child)
    assert.equal((await grey()).child, dated.child, 'a time ahead of the clock reopens every call')
    // An older file put in its place counts too.
    half('n / 9')
    utimesSync(file, new Date(0), new Date(0))
    assert.equal((await grey()).grey, 20)

    // A file that is gone: the build says so, instead of an answer from the old film.
    rmSync(file)
    await assert.rejects(session.open(), /half\.ts/)
    half('n / 2')
    assert.equal((await grey()).grey, 90)
  } finally {
    session.close()
  }
})

test('an edit to a linked file while the source opens is not missed (#872)', async () => {
  const { root } = linkedFilm()
  const entry = join(root, 'src', 'composition.ts')
  // The source edits the linked file itself, once, as it opens: after the build read it.
  writeFileSync(
    entry,
    `import { writeFileSync } from 'node:fs'\n${readFileSync(entry, 'utf8').replace(
      'const canvas =',
      "if (colour === 200) writeFileSync('src/shared/colour.ts', 'export const colour = 60')\n  const canvas =",
    )}`,
  )
  const session = createNodeSession(root, { trusted: true })
  try {
    const first = (await session.open()).child
    assert.deepEqual(await first.inspect(0), { grey: 100 })
    const second = (await session.open()).child
    assert.deepEqual(await second.inspect(0), { grey: 30 })
    assert.equal((await session.open()).child, second)
  } finally {
    session.close()
  }
})

test('a module each build writes to out/ does not reopen the source at every call (#872)', async () => {
  const { root } = linkedFilm()
  // Vite writes the built config here; without it, beside the config, which the watcher sees.
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(
    join(root, 'vite.config.ts'),
    `import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const out = join(import.meta.dirname, 'out')
const buildStart = () => {
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'gen.ts'), 'export const gen = 1')
}
export default { plugins: [{ name: 'codegen', buildStart }] }
`,
  )
  const entry = join(root, 'src', 'composition.ts')
  writeFileSync(
    entry,
    `import { gen } from '../out/gen.ts'\nexport const used = gen\n${readFileSync(entry, 'utf8')}`,
  )
  const session = createNodeSession(root)
  try {
    const first = (await session.open()).child
    assert.ok(first.unheld?.some((f) => f.endsWith('gen.ts')))
    assert.equal((await session.open()).child, first)
  } finally {
    session.close()
  }
})
