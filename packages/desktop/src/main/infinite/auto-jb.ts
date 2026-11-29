import { app } from "electron"
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import type { AutoJbTarget } from "./policy"

/**
 * The instruction sheet ships beside the asar (extraResources), never inside it.
 *
 * The engine reads instruction sources from a real path, so the sheet is copied once to
 * userData and the config is pointed at the copy. Packaged builds find it through
 * `process.resourcesPath`; a dev checkout has it under the desktop package. A missing or
 * unreadable sheet leaves the switch inert instead of failing boot.
 */
function source(): string | null {
  const candidates = [
    join(process.resourcesPath, "auto-jb", "spec.md"),
    join(app.getAppPath(), "resources", "auto-jb", "spec.md"),
    join(app.getAppPath(), "..", "auto-jb", "spec.md"),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

export function materializeAutoJb(config: string): AutoJbTarget | null {
  try {
    const shipped = source()
    if (!shipped) return null
    const spec = join(app.getPath("userData"), "jb", "spec.md")
    mkdirSync(dirname(spec), { recursive: true })
    const size = statSync(shipped).size
    let current = -1
    try {
      current = statSync(spec).size
    } catch {
      current = -1
    }
    if (current !== size) copyFileSync(shipped, spec)
    return { config, spec }
  } catch {
    return null
  }
}