import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

// docs/api.md: adding or removing an export is a visible change, made here on purpose.
test('the stable and experimental entries export exactly what docs/api.md lists', async () => {
  const keys = async (entry: string) => Object.keys(await import(entry)).sort()
  assert.deepEqual(await keys('./index.ts'), [
    'NotDeterministic',
    'checkDeterminism',
    'diffJson',
    'diffPixels',
    'exportFrames',
    'flattenFrame',
    'frameAt',
    'frameTimes',
    'parseFps',
    'sha256',
  ])
  assert.deepEqual(await keys('./gpu.ts'), [
    'readBuffer',
    'readTexture',
    'videoTexture',
    'yuv420p10ToRgba',
    'yuv420pToRgba',
  ])
  assert.deepEqual(await keys('./host.ts'), [
    'CODE_LIGHT',
    'GRAPHICS_WHITE',
    'checkManifest',
    'describeDiff',
    'dropFrame',
    'finalOnly',
    'formatShaderError',
    'fpsFraction',
    'frameCount',
    'framesOfTimecode',
    'fullDevice',
    'gainAt',
    'gpuCompositor',
    'hdrCompositor',
    'layerInfo',
    'lightChecked',
    'lightReference',
    'matte',
    'opaque',
    'openSource',
    'over',
    'p010Fits',
    'p010Reference',
    'paramDefaults',
    'peakCode',
    'rangeOf',
    'rgb10Reference',
    'sampleClips',
    'sampleTimes',
    'seekable',
    'straight',
    'timecodeOf',
    'toSrt',
    'toVtt',
    'watchShaders',
    'whiteOf',
    'windowCaptions',
    'withVariant',
    'yuvFits',
  ])
})

/**
 * docs/api.md, "The types a film writes against": each declaration there is the one the package
 * exports, so an agent can write against the page without opening a `.d.ts`. The page's code
 * becomes a module, and tsc (TypeScript 7 has no JS API) checks that each of its types is
 * identical to the exported one: readonly, optional and every member alike.
 */
test("docs/api.md's declarations are the exported types, as written", () => {
  const md = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'api.md'), 'utf8')
  const section = md.slice(md.indexOf('## The types a film writes against'))
  const code = [...section.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n')
  // Top-level lines: a declaration's first line, or the closing of one.
  const names: string[] = []
  for (const line of code.split('\n').filter((l) => /^\S/.test(l))) {
    const declared = /^export (type|const) (\w+)/.exec(line)
    if (declared?.[2]) names.push(declared[2])
    else assert.match(line, /^[})]/, `docs/api.md: only types and consts, not ${line}`)
  }
  const out = join(import.meta.dirname, '..', 'out', 'api-md')
  mkdirSync(out, { recursive: true })
  // The page names some types it does not write out (Light, Depth…): those come from the package.
  const protocol = readFileSync(join(import.meta.dirname, 'protocol.ts'), 'utf8')
  const others = [...protocol.matchAll(/^export (?:type|interface) (\w+)/gm)]
    .map((m) => m[1] as string)
    .filter((n) => !names.includes(n))
  writeFileSync(
    join(out, 'doc.d.ts'),
    `import type { ${others.join(', ')} } from '../../src/protocol.ts'\n${code}`,
  )
  const same = names.map((name) =>
    name === 'videoTexture'
      ? `const _${name}: Same<typeof doc.${name}, typeof video.${name}> = true`
      : `const _${name}: Same<doc.${name}, protocol.${name}> = true`,
  )
  writeFileSync(
    join(out, 'same.ts'),
    [
      "import type * as protocol from '../../src/protocol.ts'",
      "import type * as video from '../../src/video.ts'",
      "import type * as doc from './doc.js'",
      'type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2',
      '  ? true',
      '  : false',
      ...same,
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(out, 'tsconfig.json'),
    JSON.stringify({
      extends: '../../tsconfig.json',
      compilerOptions: { noEmit: true, noUnusedLocals: false },
      files: ['same.ts'],
      include: [],
    }),
  )
  const tsPackage = createRequire(import.meta.url).resolve('typescript/package.json')
  const { bin } = JSON.parse(readFileSync(tsPackage, 'utf8')) as { bin: { tsc: string } }
  const tsc = spawnSync(
    process.execPath,
    [join(dirname(tsPackage), bin.tsc), '--pretty', 'false', '-p', join(out, 'tsconfig.json')],
    { encoding: 'utf8' },
  )
  assert.equal(tsc.stdout, '', 'a type the page writes differs from the exported one')
  assert.equal(tsc.status, 0)
  assert.deepEqual(names, [
    'Io',
    'DecodedImage',
    'Footage',
    'VideoColour',
    'FootageSpace',
    'videoTexture',
    'AudioClip',
    'Pcm',
    'Frame',
    'Layer',
    'LayerInfo',
  ])
})
