/**
 * Regenerates src/catalog.generated.json from a sauron skills checkout.
 *
 *   bun run script/sync.ts ../sauron/skills
 *   bun run script/sync.ts            # defaults to $SAURON_SKILLS or ./vendor/sauron/skills
 *
 * Deterministic: same input tree produces byte-identical output, so the file diffs
 * cleanly when sauron moves. Duplicate skill names abort the run — IDs are the
 * skill name and a silent collision would shadow one skill with another.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/
const LIST_ITEM = /^\s*-\s+(.*)$/
const KEY_LINE = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/

export type CatalogEntry = {
  id: string
  name: string
  department: string
  description: string
  ownerAgent?: string
  triggerCommand?: string
  antiPatterns: string[]
  body: string
}

type Frontmatter = Record<string, string | string[]>

function parseFrontmatter(source: string): { data: Frontmatter; body: string } | undefined {
  const match = FRONTMATTER.exec(source)
  if (!match) return undefined
  const data: Frontmatter = {}
  let current: string | undefined
  let pending: string[] | undefined
  const flush = () => {
    if (!current || !pending) return
    const folded = pending.join(" ").replace(/\s+/g, " ").trim()
    if (folded.length > 0) data[current] = folded
    pending = undefined
  }
  for (const raw of match[1].split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "")
    if (!line || line.trimStart().startsWith("#")) continue
    const item = LIST_ITEM.exec(line)
    if (item) {
      if (!current) continue
      pending = undefined
      const existing = data[current]
      const value = item[1].trim().replace(/^["']|["']$/g, "")
      if (Array.isArray(existing)) existing.push(value)
      else data[current] = [value]
      continue
    }
    const key = KEY_LINE.exec(line)
    if (key) {
      flush()
      current = key[1]
      const value = key[2].trim()
      if (!value || value === ">" || value === ">-" || value === "|" || value === "|-") {
        data[current] = []
        pending = []
        continue
      }
      data[current] = value.replace(/^["']|["']$/g, "")
      continue
    }
    // Indented continuation of a folded block scalar.
    if (current && pending && /^\s+\S/.test(line)) pending.push(line.trim())
  }
  flush()
  return { data, body: source.slice(match[0].length).trim() }
}

const scalar = (data: Frontmatter, key: string) => {
  const value = data[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

const list = (data: Frontmatter, key: string) => {
  const value = data[key]
  if (Array.isArray(value)) return value
  if (typeof value === "string" && value.length > 0) return [value]
  return []
}

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    // Dotted directories hold tooling; underscore ones hold the authoring template, which is
    // a shape to copy, not a skill the picker should offer.
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await walk(full)))
      continue
    }
    if (entry.isFile() && entry.name === "SKILL.md") files.push(full)
  }
  return files
}

export async function buildCatalog(root: string): Promise<{ entries: CatalogEntry[]; skipped: string[] }> {
  const entries: CatalogEntry[] = []
  const skipped: string[] = []
  const seen = new Map<string, string>()
  for (const filepath of await walk(root)) {
    const source = await readFile(filepath, "utf8")
    const parsed = parseFrontmatter(source)
    if (!parsed) throw new Error(`missing frontmatter: ${filepath}`)
    const name = scalar(parsed.data, "name")
    const description = scalar(parsed.data, "description")
    const relative = path.relative(root, filepath).split(path.sep)
    // Nested reference skills omit `department`; the first path segment is the department.
    const department = scalar(parsed.data, "department") ?? relative[0]
    if (!name || !department || !description) {
      skipped.push(`${filepath} (missing ${[!name && "name", !department && "department", !description && "description"].filter(Boolean).join(", ")})`)
      continue
    }
    // The relative directory is unique by construction; the frontmatter name is not
    // (sauron nests reference skills whose names repeat).
    const id = relative.slice(0, -1).join("/")
    if (seen.has(id)) {
      throw new Error(`duplicate skill id "${id}": ${seen.get(id)} and ${filepath}`)
    }
    seen.set(id, filepath)
    entries.push({
      id,
      name,
      department,
      description,
      ...(scalar(parsed.data, "ownerAgent") === undefined ? {} : { ownerAgent: scalar(parsed.data, "ownerAgent")! }),
      ...(scalar(parsed.data, "triggerCommand") === undefined
        ? {}
        : { triggerCommand: scalar(parsed.data, "triggerCommand")! }),
      antiPatterns: list(parsed.data, "antiPatternsPrevented"),
      body: parsed.body,
    })
  }
  return { entries: entries.toSorted((a, b) => a.id.localeCompare(b.id)), skipped }
}

async function main() {
  const root = path.resolve(
    process.argv[2] ?? process.env.SAURON_SKILLS ?? path.join(import.meta.dir, "..", "vendor", "sauron", "skills"),
  )
  const { entries: catalog, skipped } = await buildCatalog(root)
  for (const item of skipped) console.warn(`skipped ${item}`)
  const output = path.join(import.meta.dir, "..", "src", "catalog.generated.json")
  await mkdir(path.dirname(output), { recursive: true })
  const departments = [...new Set(catalog.map((entry) => entry.department))].toSorted()
  await writeFile(
    output,
    JSON.stringify({ generatedFrom: "iging/sauron", departments, skills: catalog }, null, 0) + "\n",
  )
  const bytes = (await readFile(output)).byteLength
  console.log(`${catalog.length} skills, ${departments.length} departments, ${(bytes / 1024 / 1024).toFixed(2)} MB -> ${output}`)
}

if (import.meta.main) await main()
