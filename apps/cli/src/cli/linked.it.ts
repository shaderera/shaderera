import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { cli } from '../fixtures/cli.ts'
import { linkedFilm } from '../fixtures/linked.ts'
import type { Finding } from './findings.ts'

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0
const WARNING =
  /The film uses 2 modules its revision does not hold: \.\.\/lib\/half\.ts, \.\.\/shared\/colour\.ts\./

const linked = (stdout: string): Finding[] =>
  JSON.parse(stdout).findings.filter((f: Finding) => f.code === 'linked-source')

/** Changes the project's shaderera.json. */
const declare = (root: string, keys: object) => {
  const file = join(root, 'shaderera.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...keys }))
}

test('check and render name the modules the revision does not hold, once a run, and still pass (#871)', async () => {
  const { root } = linkedFilm()
  declare(root, { variants: { short: { duration: 0.5 } } })
  const check = await cli('check', '--samples', '2', '--variants', 'all', '--root', root)
  assert.equal(check.status, 0, check.stderr)
  assert.match(check.stdout, WARNING)
  assert.equal(check.stdout.match(/The film uses/g)?.length, 1)
  const json = await cli('check', '--samples', '2', '--json', '--root', root)
  assert.equal(json.status, 0, json.stderr)
  assert.deepEqual(
    linked(json.stdout).map((f) => f.severity),
    ['warning'],
  )
  if (!ffmpeg) return
  const render = await cli('render', '--workers', '2', '--root', root)
  assert.equal(render.status, 0, render.stderr)
  assert.match(render.stderr, WARNING)
  assert.equal(render.stderr.match(/The film uses/g)?.length, 1)
  assert.equal(linked((await cli('render', '--json', '--root', root)).stdout).length, 1)
  // The browser host serves the source instead of building it: the same modules.
  const browser = await cli('render', '--host', 'browser', '--to', '0.2', '--root', root)
  assert.equal(browser.status, 0, browser.stderr)
  assert.match(browser.stderr, WARNING)
})

test('save names the links it left out; job says the file it lacks is linked or outside (#871)', async () => {
  const { root } = linkedFilm()
  const saved = await cli('save', '--root', root)
  assert.equal(saved.status, 0, saved.stderr)
  assert.match(saved.stderr, /links left out of the revision: src\/shared\b/)
  const again = await cli('save', '--json', '--root', root)
  assert.deepEqual(JSON.parse(again.stdout).result.links, ['src/shared'])

  const job = await cli('job', '--root', root)
  assert.equal(job.status, 2)
  assert.match(job.stderr, /\.\/shared\/colour\.ts is behind the link src\/shared/)
  assert.match(job.stderr, /\.\.\/\.\.\/lib\/half\.ts is outside the project/)
  assert.match(job.stderr, /copy them into the project/)
  // An import that is only wrong says nothing of links.
  writeFileSync(join(root, 'src', 'composition.ts'), "export { default } from './gone.ts'\n")
  const gone = await cli('job', '--root', root)
  assert.match(gone.stderr, /Could not resolve '\.\/gone\.ts'/)
  assert.doesNotMatch(gone.stderr, /is behind|is outside/)
})

test('job explains an entry behind a link, and names what a job that still builds leaves out (#871)', async () => {
  const { base, root } = linkedFilm()
  // The whole source is a link: the frozen copy has no entry.
  const behind = join(base, 'behind')
  mkdirSync(behind)
  writeFileSync(join(behind, 'shaderera.json'), readFileSync(join(root, 'shaderera.json')))
  symlinkSync(join(root, 'src'), join(behind, 'src'), 'junction')
  const entry = await cli('job', '--root', behind)
  assert.equal(entry.status, 2)
  assert.match(entry.stderr, /\.\/src\/composition\.ts is behind the link src\. .*copy it into/)

  // A glob through a link matches nothing in the frozen copy, and a linked package is drawn live:
  // both build.
  mkdirSync(join(base, 'kit'))
  writeFileSync(join(base, 'kit', 'package.json'), '{"name":"kit","main":"./index.ts"}')
  writeFileSync(join(base, 'kit', 'index.ts'), 'export const kit = 1\n')
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(join(base, 'kit'), join(root, 'node_modules', 'kit'), 'junction')
  writeFileSync(
    join(root, 'src', 'composition.ts'),
    `import { kit } from 'kit'
export const used = [kit, import.meta.glob('./shared/*.ts', { eager: true })]
export default () => ({ render: () => ({}) })
`,
  )
  const job = await cli('job', '--name', 'g', '--root', root)
  assert.equal(job.status, 0, job.stderr)
  assert.match(job.stderr, /links left out of the revision: src\/shared \(/)
  assert.match(
    job.stderr,
    /The film uses a module its revision does not hold: \.\.\/kit\/index\.ts\./,
  )
  assert.equal(JSON.parse(job.stdout).name, 'g')
  const json = await cli('job', '--name', 'g', '--json', '--root', root)
  assert.equal(linked(json.stdout).length, 1)
})

test('a bake input that holds a link is refused: when baked, and when a render checks its stamp (#871)', async () => {
  const { base, root } = linkedFilm()
  mkdirSync(join(root, 'tools'))
  writeFileSync(
    join(root, 'tools', 'sim.mjs'),
    "import { writeFileSync } from 'node:fs'\nwriteFileSync('out/sim/f.0000.txt', '1')\n",
  )
  const inputs = (...paths: string[]) =>
    declare(root, {
      bakes: {
        sim: {
          command: 'node tools/sim.mjs',
          inputs: paths,
          dir: 'out/sim',
          frames: 'f.####.txt',
        },
      },
    })
  inputs('tools')
  // src/shared is a link too, but no input holds it.
  const made = await cli('bake', '--root', root)
  assert.equal(made.status, 0, made.stderr)
  symlinkSync(join(base, 'shared'), join(root, 'tools', 'shared'), 'junction')
  const refusal = /A bake input holds a link, tools\/shared/
  const still = await cli('still', '0', '--root', root)
  assert.equal(still.status, 2)
  assert.match(still.stderr, refusal)
  const bake = await cli('bake', '--root', root)
  assert.equal(bake.status, 2)
  assert.match(bake.stderr, refusal)
  // Refused before the last run's frames are removed.
  assert.ok(existsSync(join(root, 'out', 'sim', 'f.0000.txt')))
  // An input behind a link names the link, not only a missing file.
  inputs('src/shared/colour.ts')
  assert.match((await cli('bake', '--root', root)).stderr, /A bake input .* a link, src\/shared/)
})
