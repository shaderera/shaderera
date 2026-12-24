import { realpathSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { outside } from '../node/inside.ts'
import { locate } from '../project/dependencies.ts'
import { slash } from '../project/revisions.ts'

/** How many modules the warning names before it counts the rest. */
const NAMED = 5

/** Names the project's links a save left out (`links`) on stderr; nothing when there are none. */
export const noteLinks = (links: readonly string[]) => {
  if (links.length > 0)
    console.error(
      `links left out of the revision: ${links.join(', ')} (never followed: copy the files the film needs into the project)`,
    )
}

/**
 * A warning naming the film's modules that its revision does not hold (`files`, an open child's
 * `unheld`), or null (#871): two different films would carry one revision id. Shaderera's own
 * packages, linked in its repository, are not the film's: a job records their version.
 */
export const linkedWarning = (root: string, files: readonly string[]): string | null => {
  const cli = realpathSync.native(fileURLToPath(new URL('../..', import.meta.url)))
  const own = [cli, locate('@shaderera/core', cli) ?? cli]
  const project = realpathSync.native(root)
  const names = files
    .filter((f) => own.every((dir) => outside(dir, f)))
    .map((f) => slash(relative(project, f)))
  if (names.length === 0) return null
  const [modules, them] =
    names.length > 1 ? [`${names.length} modules`, 'them'] : ['a module', 'it']
  const more = names.length > NAMED ? ` and ${names.length - NAMED} more` : ''
  return `The film uses ${modules} its revision does not hold: ${names.slice(0, NAMED).join(', ')}${more}. A revision holds the project's own files only, never one behind a link, outside the project or in out/, so the film cannot be made again from it. Copy ${them} into the project.`
}
