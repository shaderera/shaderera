import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import type { Manifest } from '@shaderera/core'
import { alive } from '../deliver/claim.ts'
import { linkedFilm } from '../fixtures/linked.ts'
import { buildNode } from './build.ts'
import { findProject } from './project.ts'

test('a process this user may not signal is alive', {
  skip: process.getuid?.() === 0 && 'root may signal any process',
}, () => {
  // EPERM: the System process on Windows, init elsewhere.
  assert.equal(alive(process.platform === 'win32' ? 4 : 1), true)
  assert.equal(alive(process.pid), true)
})

test('a build error leaves as plain text, without colour codes', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shaderera-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'entry.ts'), 'export const render = (t =>\n')
  const manifest = { entry: './entry.ts' } as Manifest
  await assert.rejects(buildNode({ root, manifest }), (e: Error) => {
    assert.match(e.message, /entry\.ts/)
    assert.equal(e.message.includes('\x1b'), false)
    return true
  })
})

test('a build names the modules a revision does not hold: linked, outside and left-out files (#871)', async () => {
  const { base, root } = linkedFilm()
  // Held by the revision, or an installed package's: neither is named. One in out/ is.
  mkdirSync(join(root, 'out'))
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(root, 'src', 'own.ts'), 'export const own = () => 1\n')
  writeFileSync(join(root, 'out', 'made.ts'), 'export const made = 1\n')
  writeFileSync(join(root, 'node_modules', 'x', 'index.ts'), 'export const x = 1\n')
  const entry = join(root, 'src', 'composition.ts')
  writeFileSync(
    entry,
    `import { own } from './own.ts'
import { made } from '../out/made.ts'
import { x } from '../node_modules/x/index.ts'
export const used = [own(), made, x]
${readFileSync(entry, 'utf8')}`,
  )
  const { unheld } = await buildNode(await findProject(root))
  assert.deepEqual(
    unheld.map((f) => relative(realpathSync.native(base), f).replaceAll('\\', '/')).sort(),
    ['film/out/made.ts', 'lib/half.ts', 'shared/colour.ts'],
  )
})
