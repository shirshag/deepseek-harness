/**
 * Observe the files a command produced, by comparing its working directory
 * before and after the run.
 *
 * A shell command is opaque: nothing in its text says which files it writes, so
 * a call-time presenter cannot name them the way `write` and `edit` can. The
 * only honest source is the directory itself. This is deliberately shallow and
 * capped — it exists to surface the deliverable a model just generated (a
 * spreadsheet, a deck, a report), not to be a general change-tracking system,
 * and it must never cost more than the command it observes.
 * @module @gyaani/dsh-shell/produced
 */

import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

/** How deep below the working directory a produced file is noticed. */
const MAX_DEPTH = 3

/** Upper bound on entries examined, so a huge tree cannot stall a fast command. */
const MAX_ENTRIES = 4000

/** Most produced files reported for one call; the rest are dropped silently. */
const MAX_PRODUCED = 20

/**
 * Directory names never descended into. Build and VCS trees churn constantly
 * and hold nothing a user would call a deliverable, and `.dsh-cloud` is the
 * cloud staging area owned by `@gyaani/dsh-tool-blob`.
 */
const SKIPPED_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.venv', 'venv', '__pycache__',
  '.next', '.nuxt', '.cache', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  'dist', 'build', 'target', 'coverage', '.dsh-cloud',
])

/** One directory census: path relative to the root, mapped to a change stamp. */
export type WorkspaceSnapshot = ReadonlyMap<string, string>

/** An unreadable or absent directory censuses as empty rather than failing the call. */
const EMPTY: WorkspaceSnapshot = new Map()

/**
 * Census the files under a working directory.
 * @param root - absolute working directory; `undefined` (no resolvable cwd) censuses nothing.
 * @returns relative path → change stamp, empty when the directory cannot be read.
 */
export async function snapshotWorkspace(root: string | undefined): Promise<WorkspaceSnapshot> {
  if (root === undefined) return EMPTY
  const files = new Map<string, string>()
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  while (queue.length > 0 && files.size < MAX_ENTRIES) {
    const { dir, depth } = queue.shift() as { dir: string; depth: number }
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' })
    } catch {
      // A directory that vanished or denies listing simply contributes nothing.
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.isDirectory()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth + 1 > MAX_DEPTH || SKIPPED_DIRECTORIES.has(entry.name)) continue
        queue.push({ dir: path, depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      if (files.size >= MAX_ENTRIES) break
      try {
        const info = await stat(path)
        files.set(relative(root, path), `${info.size}:${info.mtimeMs}`)
      } catch {
        // Raced away between listing and stat; it is not a produced file.
      }
    }
  }
  return files
}

/**
 * The files that appeared or changed between two censuses of the same root.
 * @param before - census taken before the command ran.
 * @param after - census taken after it returned.
 * @returns model-facing relative paths, slash-separated, newest-first by stamp, capped.
 */
export function producedBetween(before: WorkspaceSnapshot, after: WorkspaceSnapshot): string[] {
  const changed: string[] = []
  for (const [path, stamp] of after) {
    if (before.get(path) !== stamp) changed.push(path)
  }
  // A deterministic order beats directory order, and the shortest paths are the
  // ones a user recognizes: a deliverable lands beside the command, not deep.
  changed.sort((left, right) => left.split(sep).length - right.split(sep).length || left.localeCompare(right))
  return changed.slice(0, MAX_PRODUCED).map(path => path.replaceAll('\\', '/'))
}
