import raw from "./catalog.generated.json" with { type: "json" }
import type { Catalog, Entry } from "./schema.js"

const catalog = raw as Catalog

/** Every embedded skill, sorted by id. Immutable for the life of the process. */
export const skills: ReadonlyArray<Entry> = catalog.skills

export const departments: ReadonlyArray<string> = catalog.departments

export const generatedFrom: string = catalog.generatedFrom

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
