import { Skill } from "@opencode/core/skill"
import { Location } from "@opencode/core/location"
import { DetectInput, Skills, empty, scan } from "@opencode/skills"
import { HttpApiBuilder } from "effect/http-api"
import { Effect } from "effect"
import { Api } from "../api"
import { response } from "../location"

// A fingerprint walks the tree, so it is cached per directory. The TTL is short
// enough that adding a dependency is picked up without a restart, and the map is
// capped so a client cannot grow it without bound by varying the directory.
const TTL = 30_000
const MAX_DIRECTORIES = 64
const fingerprints = new Map<string, { at: number; value: ReturnType<typeof empty> }>()

const fingerprint = (directory: string) =>
  Effect.gen(function* () {
    const cached = fingerprints.get(directory)
    if (cached && Date.now() - cached.at < TTL) return cached.value
    const value = yield* Effect.promise(() => scan(directory)).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("skill fingerprint failed", { directory, cause }).pipe(Effect.as(empty)),
      ),
    )
    if (fingerprints.size >= MAX_DIRECTORIES) {
      const oldest = fingerprints.keys().next()
      if (!oldest.done) fingerprints.delete(oldest.value)
    }
    fingerprints.set(directory, { at: Date.now(), value })
    return value
  })

export const SkillHandler = HttpApiBuilder.group(Api, "server.skill", (handlers) =>
  handlers
    .handle("skill.list", () => response(Skill.Service.use((skill) => skill.list())))
    .handle("skill.detect", (ctx) =>
      response(
        Effect.gen(function* () {
          const location = yield* Location.Service
          const input = ctx.payload satisfies DetectInput
          const project = yield* fingerprint(location.directory)
          return Skills.detect(input.text, project, { limit: input.limit, selected: input.selected })
        }),
      ),
    ),
)
