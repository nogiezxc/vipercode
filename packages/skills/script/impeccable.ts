import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"

/**
 * Builds src/impeccable.generated.json from the vendored skill in vendor/impeccable.
 *
 * The vendored tree is the upstream skill (SKILL.md plus reference/*.md), pinned by
 * vendor/impeccable/VENDORED.md. The catalog entry for each mode carries the whole
 * document so a running app never reads the filesystem for a skill.
 *
 * Run: bun ./script/impeccable.ts
 */

const root = path.join(import.meta.dir, "..")
const vendor = path.join(root, "vendor", "impeccable")

type Mode = { file: string; id: string; name: string; description: string }

const mode = (file: string, id: string, description: string): Mode => ({
  file,
  id,
  name: `impeccable-${id}`,
  description,
})

const MODES: Mode[] = [
  mode("audit", "audit", "Audit a rendered interface: craft, contrast, spacing, hierarchy, states and accessibility defects with evidence."),
  mode("critique", "critique", "Critique a design as a design review: scored assessment, what works, what fails, and the direction that fixes it."),
  mode("polish", "polish", "Polish an existing UI without redesigning it: spacing, alignment, rhythm, states, borders, icons and small detail."),
  mode("layout", "layout", "Rework layout and composition: grid, spacing scale, alignment, page structure, and hierarchy across breakpoints."),
  mode("typeset", "typeset", "Fix typography: type scale, line height, tracking, weight, font pairing, readable measure and text rhythm."),
  mode("colorize", "colorize", "Build a color system: palette, contrast, semantic tokens, surfaces, and dark and light modes."),
  mode("animate", "animate", "Design motion: transitions, easing, duration, reduced motion, entrance and interaction feedback."),
  mode("clarify", "clarify", "Clarify UX copy: labels, empty states, errors, microcopy, button text and instructions."),
  mode("distill", "distill", "Simplify a cluttered interface: remove, merge, prioritise, and cut visual noise until the screen reads."),
  mode("bolder", "bolder", "Make bland UI bolder: stronger hierarchy, scale, contrast, and a point of view instead of default components."),
  mode("quieter", "quieter", "Calm loud UI: reduce saturation, ornament and competing emphasis without losing hierarchy."),
  mode("delight", "delight", "Add tasteful delight: small moments, microinteractions and personality with restraint."),
  mode("harden", "harden", "Harden UI edge cases: loading, empty, error, long text, zoom, keyboard, screen reader and responsive behaviour."),
  mode("optimize", "optimize", "Optimise UI performance: rendering cost, animation cost, asset weight and perceived speed."),
  mode("onboard", "onboard", "Design onboarding and first-run flows: empty states, guidance, progressive disclosure and activation."),
  mode("adapt", "adapt", "Adapt UI across screen sizes and platforms: responsive breakpoints, touch targets and native conventions."),
  mode("craft", "craft", "Craft-level UI detail: optical alignment, sizing, density, icons, borders and shadows that read as made."),
  mode("craft-floor", "craft-floor", "The quality floor for every interface: banned patterns, required states and reflexes no detector catches."),
  mode("foundations", "foundations", "Design foundations: spacing scale, radii, elevation, motion tokens and type scale as reusable tokens."),
  mode("component-review", "component-review", "Review one component in isolation across states, sizes and themes before it ships."),
  mode("visualize", "visualize", "Visualise data and concepts: charts, diagrams and information graphics that stay readable."),
  mode("generate", "generate", "Generate visual assets: imagery direction, prompts and placement that fit the committed world."),
  mode("new-work", "new-work", "Start a new surface or a redesign: brief, direction, visual world and build path."),
  mode("extract", "extract", "Extract an existing UI into a design system: tokens, primitives, rules and documentation."),
  mode("shape", "shape", "Shape an ambiguous request into a design brief: audience, job, constraints and success."),
  mode("document", "document", "Document a design system in DESIGN.md: tokens, rules, rationale and examples."),
  mode("critique-rubric", "critique-rubric", "The critique rubric: scoring axes for a design review when a critique needs a number."),
  mode("region-map", "region-map", "Map the regions of a page or screen so a review covers every one of them."),
]

const frontmatter = (text: string) => {
  if (!text.startsWith("---\n")) return { meta: {} as Record<string, string>, body: text }
  const end = text.indexOf("\n---", 4)
  if (end < 0) return { meta: {} as Record<string, string>, body: text }
  const head = text.slice(4, end)
  const meta: Record<string, string> = {}
  for (const line of head.split("\n")) {
    const match = /^([a-zA-Z_]+):\s*(.*)$/.exec(line.trim())
    if (match) meta[match[1]] = match[2].replace(/^"|"$/g, "")
  }
  return { meta, body: text.slice(end + 4).trimStart() }
}

const read = (file: string) => readFile(path.join(vendor, file), "utf8")

const skill = frontmatter(await read("SKILL.md"))
const base = {
  id: "impeccable",
  name: "impeccable",
  department: "design",
  description:
    skill.meta.description ??
    "Design director for UI work: hierarchy, layout, typography, color, motion, accessibility and design systems.",
  triggerCommand: "/impeccable",
  antiPatterns: [] as string[],
  body: skill.body,
}

const skills = [base]
for (const entry of MODES) {
  const text = await read(path.join("reference", `${entry.file}.md`))
  skills.push({
    id: `impeccable/${entry.id}`,
    name: entry.name,
    department: "design",
    description: entry.description,
    triggerCommand: `/impeccable-${entry.id}`,
    antiPatterns: [] as string[],
    body: text.trimStart(),
  })
}

const catalog = {
  generatedFrom: "pbakaus/impeccable@4.12.0 (workspace/custom-skills/impeccable)",
  departments: ["design"],
  skills: skills.toSorted((a, b) => a.id.localeCompare(b.id)),
}

await writeFile(path.join(root, "src", "impeccable.generated.json"), JSON.stringify(catalog, null, 1) + "\n")
console.log(`impeccable: ${catalog.skills.length} entries, ${JSON.stringify(catalog).length} bytes`)
