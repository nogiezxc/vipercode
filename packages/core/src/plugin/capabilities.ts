export * as CapabilitiesPlugin from "./capabilities.js"

import { define } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Effect } from "effect"
import { SessionSystemPrompt } from "../session/system-prompt.js"

const addendum = SessionSystemPrompt.capabilities

/**
 * One addendum for every model and every agent: delegation, planning, verification.
 *
 * It runs after the prompt optimizers, which replace the base prompt per provider, so a
 * single append covers GPT, Claude, the other templates and custom agent prompts alike.
 */
export const Plugin = define({
  id: "opencode.capabilities",
  effect: Effect.fn(function* (ctx) {
    const hook = (event: SessionHooks["context"]) => {
      const system = event.system[0]
      if (!system || system.text.includes(addendum)) return Effect.void
      event.system[0] = { ...system, text: `${system.text}\n\n${addendum}` }
      return Effect.void
    }
    for (const name of ["context", "compaction", "generate"] as const) yield* ctx.session.hook(name, hook)
  }),
})
