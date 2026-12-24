import { type FSWatcher, realpathSync, statSync, watch } from 'node:fs'
import { join } from 'node:path'
import { open } from '../cli/args.ts'
import type { Child } from './child.ts'
import { outside } from './inside.ts'
import type { Project } from './project.ts'

export type Opened = { project: Project; child: Child }
export type NodeSession = {
  open(): Promise<Opened>
  /** Closes the child (resolved once it and its clip decoders have exited); the next open reopens. */
  drop(): Promise<void>
  close(): void
}

/**
 * Paths under the root that are not the project's: installs, builds, renders, saved revisions
 * (versions/: saving one is not an edit), and the log folder
 * NVIDIA's driver creates in a GPU process's working directory (the child runs in the root). A
 * change there must not close a child that is answering a call.
 */
export const notProject = (file: string): boolean =>
  /^(node_modules|\.shaderera|out|versions|NVIDIA Corporation)([\\/]|$)/.test(file)

/**
 * Whether one of `files` was edited, replaced or removed since this call, or modified between
 * `since` (in ms, when their build began) and this call, when the build may have read it before the
 * edit. A time ahead of the clock says nothing of when it was modified: only a change of it counts.
 */
const editedSince = (files: readonly string[], since: number): (() => boolean) => {
  const modified = (file: string) => {
    try {
      return statSync(file).mtimeMs
    } catch {
      return undefined
    }
  }
  const now = Date.now()
  const before = files.map(modified)
  const during = before.some(
    (m) => m === undefined || (Math.floor(m) > since && Math.floor(m) <= now),
  )
  return () => during || files.some((file, i) => modified(file) !== before[i])
}

/**
 * One cached Node child for a project (`variant` and `host` as the CLI's flags), with the project
 * as it was read when the child opened.
 * Both are dropped together, and lazily rebuilt, when a project file changes (shaderera.json too).
 * The watcher does not see the film's modules behind a link or outside the root: each open compares
 * their modification times instead (#872). One in out/ is left alone, as notProject leaves it: a
 * build may write it.
 */
export const createNodeSession = (
  root: string,
  o: { trusted?: boolean; timeout?: string; variant?: string; host?: string } = {},
): NodeSession => {
  let opened: Promise<Opened & { edited: () => boolean }> | null = null
  let since = 0
  const drop = async () => {
    const was = opened
    opened = null
    await was?.then(({ child }) => child.close()).catch(() => {})
  }
  // On Windows a read reports `change` too, once it moves the access time (NTFS updates it when
  // the last one is an hour old), so a change counts only when the file was modified after the
  // child opened. On macOS a watch just started reports the files written shortly before it, as
  // added, so an added or renamed file counts only when it changed after the child opened (a move
  // sets the change time). What was written before is in the child: its build reads it after.
  // A file that is gone always counts.
  const edited = (event: string, file: string) => {
    try {
      const s = statSync(join(root, file))
      return Math.floor(event === 'change' ? s.mtimeMs : Math.max(s.mtimeMs, s.ctimeMs)) > since
    } catch {
      return true
    }
  }
  const watcher: FSWatcher = watch(root, { recursive: true }, (event, file) => {
    if (file && !notProject(file) && edited(event, file)) void drop()
  })
  return {
    open: async () => {
      const cached = opened
      const stale = cached && (await cached.then((c) => c.edited()).catch(() => false))
      // Unless the watcher or another call dropped it meanwhile.
      if (stale && opened === cached) void drop()
      if (!opened) {
        const began = Date.now()
        since = began
        opened = open({ root, ...o }).then((c) => {
          const project = realpathSync.native(root)
          const files = (c.child.unheld ?? []).filter((file) => outside(project, file))
          return { ...c, edited: editedSince(files, began) }
        })
      }
      const current = opened
      current.catch(() => {
        if (opened === current) opened = null
      })
      return current
    },
    drop,
    close: () => {
      watcher.close()
      void drop()
    },
  }
}
