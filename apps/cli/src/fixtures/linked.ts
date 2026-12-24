import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './temp.ts'

/**
 * A film whose grey comes from two modules a revision does not hold: `src/shared` is a link to
 * `../shared`, and `../lib/half.ts` is imported past the project's folder. `inspect` gives the
 * grey, half of `colour`. Returns the project and a way to write each of the two.
 */
export const linkedFilm = () => {
  const base = tempDir('linked')
  const root = join(base, 'film')
  for (const dir of ['shared', 'lib', 'film/src']) mkdirSync(join(base, dir), { recursive: true })
  const colour = (n: number) =>
    writeFileSync(join(base, 'shared', 'colour.ts'), `export const colour = ${n}\n`)
  const half = (code: string) =>
    writeFileSync(join(base, 'lib', 'half.ts'), `export const half = (n: number) => ${code}\n`)
  colour(200)
  half('n / 2')
  // A junction: Windows makes one without the right to make symbolic links.
  symlinkSync(join(base, 'shared'), join(root, 'src', 'shared'), 'junction')
  writeFileSync(
    join(root, 'shaderera.json'),
    JSON.stringify({ entry: './src/composition.ts', fps: 10, duration: 1, width: 32, height: 32 }),
  )
  writeFileSync(
    join(root, 'src', 'composition.ts'),
    `import { half } from '../../lib/half.ts'
import { colour } from './shared/colour.ts'

export default ({ io }) => {
  const grey = half(colour)
  const canvas = io.canvas(32, 32)
  const ctx = canvas.getContext('2d')
  return {
    inspect: () => ({ grey }),
    render: () => {
      ctx.fillStyle = \`rgb(\${grey}, \${grey}, \${grey})\`
      ctx.fillRect(0, 0, 32, 32)
      return { color: canvas }
    },
  }
}
`,
  )
  return { base, root, colour, half }
}
