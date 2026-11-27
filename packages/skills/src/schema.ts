import { Schema } from "effect"

export const ID = Schema.String.pipe(Schema.brand("Skills.ID"), Schema.annotate({ identifier: "Skills.ID" }))
export type ID = typeof ID.Type

/** One sauron skill as embedded in the binary. `body` is the markdown after the frontmatter. */
export interface Entry {
  readonly id: string
  readonly name: string
  readonly department: string
  readonly description: string
  readonly ownerAgent?: string
  readonly triggerCommand?: string
  readonly antiPatterns: ReadonlyArray<string>
  readonly body: string
}

export interface Catalog {
  readonly generatedFrom: string
  readonly departments: ReadonlyArray<string>
  readonly skills: ReadonlyArray<Entry>
}

/** What the project looks like, gathered once per detection pass. */
export interface Fingerprint {
  readonly languages: ReadonlyArray<string>
  readonly frameworks: ReadonlyArray<string>
  readonly packages: ReadonlyArray<string>
  readonly manifests: ReadonlyArray<string>
  /** False when the scan hit its entry ceiling; detection then trusts the prompt over the tree. */
  readonly complete: boolean
}

export const Detection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  department: Schema.String,
  description: Schema.String,
  score: Schema.Number,
  reasons: Schema.Array(Schema.String),
  selected: Schema.Boolean,
})
export type Detection = typeof Detection.Type

export const DetectInput = Schema.Struct({
  text: Schema.String,
  limit: Schema.optional(Schema.Number),
  /** IDs the user picked by hand. They always rank first and score `Infinity`-equivalent. */
  selected: Schema.optional(Schema.Array(Schema.String)),
})
export type DetectInput = typeof DetectInput.Type
