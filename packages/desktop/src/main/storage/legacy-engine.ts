/**
 * Carry an older install's session store into this app's own engine root.
 *
 * The engine keeps its session database under the XDG data root the desktop redirects to
 * `userData/engine/data`. Builds that ran before that redirect used the machine's default
 * root, so upgrading left every earlier session in a database nothing opened any more: the
 * app came up with an empty list and the conversation could not be resumed. This adopts the
 * newest session store the machine still has, once, when the current one holds no sessions.
 *
 * Only the database is copied, and only when the destination has nothing to lose that was not
 * already backed up beside it. A missing or unreadable candidate is ignored: a profile with no
 * history must still start.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

/** Session rows in a store; 0 for a missing, unreadable, or pre-session database. */
export function sessionCount(database: string): number {
  if (!existsSync(database)) return 0

  let db: DatabaseSync | undefined

  try {
    db = new DatabaseSync(database, { readOnly: true })
    const row = db.prepare("SELECT count(*) AS total FROM session_v2").get() as { total?: number } | undefined

    return Number(row?.total ?? 0) || 0
  } catch {
    return 0
  } finally {
    db?.close()
  }
}

/**
 * Roots an older build could have written sessions to, newest first.
 *
 * `~/.local/share/opencode` is where the engine bundle puts its data when nothing redirects
 * XDG; `%LOCALAPPDATA%\opencode` is the same default on Windows; a sibling profile is a
 * previous install of this app under another channel.
 */
export function legacyRoots(current: string): string[] {
  const profiles = [process.env.APPDATA, process.env.LOCALAPPDATA]
    .filter((value): value is string => !!value)
    .flatMap((base) => ["ai.vipercode.desktop", "ai.vipercode.desktop.beta", "ai.vipercode.desktop.dev"]
      .map((id) => join(base, id, "engine", "data", "opencode")))

  const roots = [
    join(homedir(), ".local", "share", "opencode"),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "opencode") : "",
    process.env.APPDATA ? join(process.env.APPDATA, "opencode") : "",
    ...profiles,
  ]

  return [...new Set(roots.filter((root) => root && root !== current))]
}

/**
 * Copy the richest legacy store into `root/opencode` when this install has no sessions.
 *
 * Returns the adopted path, or undefined when there was nothing to adopt. Files already in
 * the destination are moved aside rather than deleted, so a half-written current store is
 * still recoverable by hand.
 */
export function adoptLegacyEngineData(root: string, now = Date.now()): string | undefined {
  const directory = join(root, "opencode")
  const target = join(directory, "opencode.db")

  if (sessionCount(target) > 0) return undefined

  const candidate = legacyRoots(directory)
    .map((path) => ({ path, sessions: sessionCount(join(path, "opencode.db")), at: mtime(join(path, "opencode.db")) }))
    .filter((entry) => entry.sessions > 0)
    .sort((left, right) => right.sessions - left.sessions || right.at - left.at)[0]

  if (!candidate) return undefined

  mkdirSync(directory, { recursive: true })

  // Keep whatever the current store held before the copy: it is still someone's work.
  if (existsSync(target)) renameSync(target, `${target}.pre-adopt-${now}`)

  for (const suffix of ["", "-wal", "-shm"] as const) {
    const source = join(candidate.path, `opencode.db${suffix}`)
    if (!existsSync(source)) continue
    copyFileSync(source, `${target}${suffix}`)
  }

  return candidate.path
}

function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}
