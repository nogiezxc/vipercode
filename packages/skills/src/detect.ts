import { DepartmentHints, TokenHints } from "./hints.js"
import { skills } from "./catalog.js"
import type { Detection, Entry, Fingerprint } from "./schema.js"

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "what", "have", "has", "are", "was", "were",
  "will", "would", "could", "should", "can", "may", "might", "must", "not", "but", "you", "your", "our", "its", "it's",
  "use", "using", "used", "make", "made", "add", "adds", "get", "got", "set", "sets", "let", "lets", "new", "old",
  "all", "any", "each", "every", "some", "more", "most", "less", "than", "then", "there", "here", "where", "which",
  "how", "why", "who", "also", "just", "only", "very", "much", "many", "one", "two", "per", "via", "out", "off",
  "does", "did", "done", "doing", "need", "needs", "want", "wants", "like", "look", "looks", "see", "saw", "run",
  "runs", "running", "code", "file", "files", "thing", "things", "stuff", "please", "help", "fix", "fixes", "issue",
  // Verbs that appear in half the catalog's names: matching one says nothing about the
  // prompt. "write a react component" must not rank write-a-test on the word "write".
  "write", "writes", "writing", "written", "review", "reviews", "reviewing", "build", "builds", "building",
  "create", "creates", "creating", "implement", "implements", "implementing", "refactor", "refactors",
  "update", "updates", "updating", "improve", "improves", "improving", "ensure", "ensures", "check", "checks",
  "support", "supports", "handle", "handles", "manage", "manages", "generate", "generates", "line", "lines",
  "part", "parts", "work", "works", "way", "ways", "step", "steps", "start", "starts", "change", "changes",
])

const TOKEN = /[a-z0-9]+/g

// Cheap stemming: "accessible" and "accessibility" share a five-letter prefix, and
// prefix overlap is enough here — the ranking is a picker, not a classifier.
const overlaps = (a: string, b: string) => {
  if (a === b) return true
  const shorter = a.length <= b.length ? a : b
  const longer = shorter === a ? b : a
  if (shorter.length < 5) return false
  return longer.startsWith(shorter.slice(0, 5))
}

const matches = (tokens: ReadonlySet<string>, candidate: string) => {
  if (tokens.has(candidate)) return true
  for (const token of tokens) if (overlaps(token, candidate)) return true
  return false
}

// "ui" and "ux" are two letters and carry the whole design request when they appear.
const SHORT = new Set(["ui", "ux"])

export function tokenize(value: string): string[] {
  const tokens = value.toLowerCase().match(TOKEN) ?? []
  return tokens.filter((token) => (token.length >= 3 || SHORT.has(token)) && !STOPWORDS.has(token))
}

type Index = {
  readonly entry: Entry
  readonly nameTokens: ReadonlyArray<string>
  readonly descriptionTokens: ReadonlyArray<string>
  readonly phrase: string
  readonly departmentTokens: ReadonlyArray<string>
}

// The vendor namespace is not an intent: "impeccable-polish" should rank on "polish".
const NAMESPACE = /^(impeccable|sauron)-/

const index: ReadonlyArray<Index> = skills.map((entry) => ({
  entry,
  nameTokens: Array.from(new Set(tokenize(entry.name.replace(NAMESPACE, "").replaceAll("-", " ")))),
  descriptionTokens: Array.from(new Set(tokenize(entry.description))),
  phrase: entry.name.replaceAll("-", " "),
  departmentTokens: Array.from(new Set(tokenize(entry.department.replaceAll("-", " ")))),
}))

function fingerprintScore(department: string, fingerprint: Fingerprint): { score: number; reasons: string[] } {
  const hints = DepartmentHints[department]
  if (!hints) return { score: 0, reasons: [] }
  const reasons: string[] = []
  let score = 0
  const packages = new Set(fingerprint.packages)
  const languages = new Set(fingerprint.languages)
  let packageHits = 0
  for (const name of hints.packages) {
    if (!packages.has(name)) continue
    packageHits += 1
    reasons.push(`project depends on ${name}`)
    if (packageHits >= 3) break
  }
  score += Math.min(packageHits * 4, 8)
  let languageHits = 0
  for (const name of hints.languages) {
    if (!languages.has(name)) continue
    languageHits += 1
    reasons.push(`project contains ${name}`)
    if (languageHits >= 2) break
  }
  score += Math.min(languageHits * 2, 4)
  return { score, reasons }
}

const THRESHOLD = 12

/**
 * Ranks embedded skills against a prompt and a project fingerprint.
 *
 * Pure and deterministic: the same text, fingerprint and selection always produce
 * the same ranking. Only catalog entries can come out, so the model never gets to
 * name a skill that does not exist — the failure mode this exists to prevent.
 */
export function detect(
  text: string,
  fingerprint: Fingerprint,
  options: { limit?: number; selected?: ReadonlyArray<string> } = {},
): Detection[] {
  const limit = Math.max(1, Math.min(options.limit ?? 5, 20))
  const selected = new Set(options.selected ?? [])
  const promptTokens = new Set(tokenize(text))
  const lowered = text.toLowerCase()
  const normalized = ` ${lowered.replace(/[^a-z0-9/]+/g, " ").replace(/\s+/g, " ")} `

  const results: Detection[] = []
  for (const item of index) {
    const entry = item.entry
    const reasons: string[] = []
    let score = 0
    // A skill may only rank on description overlap when something else tied it to the
    // prompt. Without this, one common word puts a whole department in the list.
    let strong = false
    // Project evidence corroborates a skill the prompt already named in more than one
    // word. A single generic name hit ("image" in "the docker image") plus "this repo has
    // TypeScript" is how an unrelated frontend skill used to outrank the devops one.
    let anchored = false

    if (selected.has(entry.id)) {
      score += 1000
      strong = true
      reasons.push("picked by the user")
    }

    // Matched against the raw text: the normalized form strips the leading slash.
    if (entry.triggerCommand && lowered.includes(entry.triggerCommand.toLowerCase())) {
      score += 200
      strong = true
      anchored = true
      reasons.push(`prompt names ${entry.triggerCommand}`)
    }

    // Single-word names like "help" or "review" are too generic to claim a phrase hit.
    const distinctive = item.nameTokens.length >= 2 || entry.name.length >= 8
    if (distinctive && item.phrase.length >= 4 && normalized.includes(` ${item.phrase} `)) {
      score += 40
      strong = true
      anchored = true
      reasons.push(`prompt names "${entry.name}"`)
    }

    let nameHits = 0
    for (const token of item.nameTokens) {
      if (!matches(promptTokens, token)) continue
      nameHits += 1
      if (nameHits <= 3) reasons.push(`name term "${token}"`)
    }
    // A one-word name is a verb the user can say outright ("polish", "harden", "bolder").
    // Scoring it like a two-word phrase hit left the design modes below the threshold.
    const nameScore = nameHits === 1 && item.nameTokens.length === 1 ? 12 : nameHits * 8
    score += Math.min(nameScore, 24)
    if (nameHits > 0) strong = true
    if (nameHits >= 2) anchored = true

    let departmentSignal = false
    for (const token of item.departmentTokens) {
      if (!promptTokens.has(token)) continue
      score += 3
      departmentSignal = true
      reasons.push(`department "${entry.department}"`)
      break
    }

    let departmentHits = 0
    for (const token of promptTokens) {
      const departments = TokenHints[token]
      if (!departments) continue
      if (!departments.includes(entry.department)) continue
      score += 3
      departmentHits += 1
      departmentSignal = true
      anchored = true
      reasons.push(`prompt mentions ${token}`)
    }

    // Two words from the same department in one prompt is a request about that
    // department even when the skill name never appears ("redesign the sidebar").
    if (!strong && departmentHits >= 2) {
      strong = true
      anchored = true
    }

    // Project evidence boosts a skill the prompt already pointed at. It never
    // qualifies one on its own, or every frontend skill ranks on every prompt.
    if (!strong) {
      if (!departmentSignal) continue
    } else if (anchored) {
      const fromProject = fingerprintScore(entry.department, fingerprint)
      score += fromProject.score
      reasons.push(...fromProject.reasons.slice(0, 2))
    }

    let descriptionHits = 0
    for (const token of item.descriptionTokens) {
      if (!matches(promptTokens, token)) continue
      descriptionHits += 1
      if (descriptionHits <= 2) reasons.push(`description term "${token}"`)
      if (descriptionHits >= 10) break
    }
    score += descriptionHits

    if (score < THRESHOLD) continue
    results.push({
      id: entry.id,
      name: entry.name,
      department: entry.department,
      description: entry.description,
      score,
      reasons: Array.from(new Set(reasons)).slice(0, 5),
      selected: selected.has(entry.id),
    })
  }

  return results
    .toSorted((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
}

/** Every skill, filtered by a substring over name, description and department. Used by the picker. */
export function search(query: string, limit = 50): Detection[] {
  const needle = query.trim().toLowerCase()
  const terms = tokenize(query)
  return skills
    .map((entry): Detection | undefined => {
      const haystack = `${entry.name} ${entry.department} ${entry.description}`.toLowerCase()
      if (needle && !haystack.includes(needle) && !terms.every((term) => haystack.includes(term))) return undefined
      const score = terms.filter((term) => entry.name.toLowerCase().includes(term)).length * 4 +
        terms.filter((term) => haystack.includes(term)).length
      return {
        id: entry.id,
        name: entry.name,
        department: entry.department,
        description: entry.description,
        score,
        reasons: [entry.department],
        selected: false,
      } satisfies Detection
    })
    .filter((item): item is Detection => item !== undefined)
    .toSorted((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
}
