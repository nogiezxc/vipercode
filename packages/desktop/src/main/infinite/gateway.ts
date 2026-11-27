import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * A keyless OpenAI-compatible host the egress check and the free lane can fall back to.
 *
 * The built-in free model route refuses this client on every address, so a rotation proves
 * nothing about it. This gateway answers without a key, which is what makes "did this exit
 * reach a provider at all" a question with an answer instead of a guess. It caps a prompt at
 * 16k characters, so it is a short-request lane, not an agent backend.
 */
export const GATEWAY_ENDPOINT = "https://text.pollinations.ai/openai"

export const GATEWAY_MODEL = "openai"

/**
 * Merge the gateway provider into the engine config, once.
 *
 * Additive: an existing `provider` block keeps every key it has, the file is rewritten only
 * when the gateway is absent, and an unreadable or unparseable file is left exactly as it is.
 */
export async function ensureGatewayProvider(configHome: string) {
  const file = join(configHome, "opencode", "opencode.json")

  const read = await readFile(file, "utf8").catch(() => "")
  if (!read) return

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(read) as Record<string, unknown>
  } catch {
    return
  }

  const provider = (parsed.provider ?? {}) as Record<string, unknown>
  if (provider.gateway) return

  provider.gateway = {
    npm: "@ai-sdk/openai-compatible",
    name: "Free gateway",
    options: { baseURL: GATEWAY_ENDPOINT, apiKey: "public" },
    models: {
      openai: { name: "openai (keyless)" },
      mistral: { name: "mistral (keyless)" },
    },
  }
  parsed.provider = provider

  await writeFile(file, JSON.stringify(parsed, null, 2), "utf8").catch(() => undefined)
}
