export * as CapabilitiesPlugin from "./capabilities.js"

import { define } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Effect } from "effect"
import { SessionSystemPrompt } from "../session/system-prompt.js"

const addendum = SessionSystemPrompt.capabilities

/**
 * One addendum for every model running the built-in prompt: delegation, planning, verification.
 *
 * It runs after the prompt optimizers, which replace the base prompt per provider, so a
 * single append covers GPT, Claude and the other templates. An agent with its own system
 * prompt is left alone: its instructions replace the built-in prompt, not extend it.
 */
export const Plugin = define({
  id: "opencode.capabilities",
  effect: Effect.fn(function* (ctx) {
    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        if ((yield* ctx.agent.get({ agentID: event.agent })).data.system) return
        const system = event.system[0]
        if (!system || system.text.includes(addendum)) return
        event.system[0] = { ...system, text: `${system.text}\n\n${addendum}` }
      }).pipe(Effect.catch(() => Effect.void))
    for (const name of ["context", "compaction", "generate"] as const) yield* ctx.session.hook(name, hook)
  }),
})
