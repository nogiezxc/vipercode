import raw from "./catalog.generated.json" with { type: "json" }
import impeccable from "./impeccable.generated.json" with { type: "json" }
import type { Catalog, Entry } from "./schema.js"

const catalog = raw as Catalog
const design = impeccable as Catalog

/**
 * Every embedded skill, sorted by id. Immutable for the life of the process.
 *
 * Two catalogs ship: the generated sauron set and the vendored design skill. They are
 * merged here rather than regenerated into one file so a vendored update never has to
 * touch the 2.7 MB generated artifact.
 */
export const skills: ReadonlyArray<Entry> = [...catalog.skills, ...design.skills].toSorted((a, b) =>
  a.id.localeCompare(b.id),
)

export const departments: ReadonlyArray<string> = [...new Set([...catalog.departments, ...design.departments])]

export const generatedFrom: string = `${catalog.generatedFrom} + ${design.generatedFrom}`

const byId = new Map(skills.map((skill) => [skill.id, skill]))

export const get = (id: string): Entry | undefined => byId.get(id)

export const has = (id: string): boolean => byId.has(id)

/** Resolves either an exact id or a bare skill name. Ambiguous names return `undefined`. */
export function resolve(value: string): Entry | undefined {
  const exact = byId.get(value)
  if (exact) return exact
  const matches = skills.filter((skill) => skill.name === value || skill.triggerCommand === value)
  return matches.length === 1 ? matches[0] : undefined
}
