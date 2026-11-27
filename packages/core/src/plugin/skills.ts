export * as SkillsPlugin from "./skills.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Skills } from "@opencode/skills"
import { Effect } from "effect"
import { AbsolutePath } from "../schema.js"
import { Skill } from "../skill.js"

/**
 * Registers the embedded sauron catalog.
 *
 * Embedded skills carry a `skill://<id>` path, which `Skill.prepare` already
 * handles: it skips the filesystem and renders the virtual body. User skills
 * loaded later by `ConfigSkillPlugin` overwrite these on id collision, so a
 * project can pin its own copy of a skill without touching the catalog.
 */
export const Plugin = define({
  id: "opencode.skills.embedded",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.skill.transform((editor) => {
      for (const entry of Skills.skills) {
        editor.add({
          id: Skill.ID.make(entry.id),
          name: Skill.Name.make(entry.name),
          description: entry.description,
          path: AbsolutePath.make(`skill://${entry.id}`),
          content: entry.body,
        })
      }
    })
  }),
})
