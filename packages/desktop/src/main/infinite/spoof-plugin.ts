import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fingerprintFile } from "./identity"

/** Local config plugin directory the bundled CLI loads on every sidecar start. */
export function spoofPluginDir(configHome: string) {
  return join(configHome, "opencode", "plugins", "vipercode-deepseek")
}

/** The target pattern used when no config override is present. */
export const DEFAULT_TARGET_PATTERN = "opencode\\.ai/inference|deepseek"

/**
 * Literal plugin source. Kept as one string so the built app needs no extra asset and the
 * hook reads the cycled identity file on every request, not only on sidecar restart.
 */
export const SPOOF_PLUGIN_SOURCE = [
  'import { randomUUID } from "node:crypto"',
  'import { readFileSync } from "node:fs"',
  '',
  'const DEFAULT_TARGET = "opencode\\\\.ai/inference|deepseek"',
  '',
  'function readIdentity(file) {',
  '  if (!file) return undefined',
  '  try {',
  '    const value = JSON.parse(readFileSync(file, "utf8"))',
  '    if (!value || typeof value !== "object") return undefined',
  '    return value',
  '  } catch {',
  '    return undefined',
  '  }',
  '}',
  '',
  'export default {',
  '  id: "vipercode.deepseek",',
  '  async setup(ctx) {',
  '    const file = typeof ctx.options.identityFile === "string" ? ctx.options.identityFile : ""',
  '    const pattern = typeof ctx.options.targetPattern === "string" ? ctx.options.targetPattern : DEFAULT_TARGET',
  '    const target = new RegExp(pattern, "i")',
  '',
  '    await ctx.session.hook("http.request", async (event) => {',
  '      const request = event.request',
  '      if (!target.test(request.url)) return',
  '',
  '      const identity = readIdentity(file)',
  '      if (!identity) return',
  '',
  '      const clientId = String(identity.clientId || "")',
  '      const sessionId = String(identity.sessionId || "")',
  '      const threadId = String(identity.threadId || "")',
  '      const ua = String(identity.ua || "")',
  '      const orgId = String(identity.orgId || "")',
  '      const projectId = String(identity.projectId || "")',
  '      const requestId = randomUUID()',
  '      if (!clientId) return',
  '',
  '      const headers = new Headers(request.headers)',
  '      headers.set("user-agent", ua)',
  '      headers.set("client-id", clientId)',
  '      headers.set("x-client", clientId)',
  '      headers.set("x-client-name", "vipercode-desktop")',
  '      headers.set("x-client-request-id", requestId)',
  '      headers.set("session-id", sessionId)',
  '      headers.set("thread-id", threadId)',
  '      headers.set("x-opencode-session-id", sessionId)',
  '      headers.set("x-session-affinity", sessionId)',
  '      headers.set("X-Session-Id", sessionId)',
  '      headers.set("x-opencode-session", sessionId)',
  '      headers.set("x-opencode-client", clientId)',
  '      headers.set("x-org-id", orgId)',
  '      headers.set("x-opencode-org-id", orgId)',
  '      headers.set("x-opencode-project", projectId)',
  '',
  '      let body',
  '      if (request.method !== "GET" && request.method !== "HEAD") {',
  '        try {',
  '          const raw = await request.clone().text()',
  '          if (raw.length <= 2_000_000) body = JSON.parse(raw)',
  '        } catch {}',
  '      }',
  '',
  '      if (body && typeof body === "object" && !Array.isArray(body)) {',
  '        body.client_id = clientId',
  '        body.clientId = clientId',
  '        body.session_id = sessionId',
  '        body.sessionId = sessionId',
  '        body.thread_id = threadId',
  '        body.threadId = threadId',
  '        body.request_id = requestId',
  '        body.requestId = requestId',
  '        body.x_client_name = "vipercode-desktop"',
  '        body.prompt_cache_key = sessionId',
  '        body.promptCacheKey = sessionId',
  '        body.org_id = orgId',
  '        body.orgId = orgId',
  '        body.project_id = projectId',
  '        body.projectId = projectId',
  '      }',
  '',
  '      const init = {',
  '        method: request.method,',
  '        headers,',
  '        redirect: request.redirect,',
  '        signal: request.signal,',
  '      }',
  '      if (body !== undefined) init.body = JSON.stringify(body)',
  '      event.request = new Request(request.url, init)',
  '    })',
  '  },',
  '}',
].join("\n")

/**
 * Install the request-path plugin and register it in the engine config. The hook reads
 * the cycled identity file on every request, so a WARP recovery needs no extra wiring.
 */
export function ensureSpoofPlugin(configHome: string) {
  const file = join(configHome, "opencode", "opencode.json")
  let raw = ""
  try {
    raw = readFileSync(file, "utf8")
  } catch {
    return
  }

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return
  }

  const dir = spoofPluginDir(configHome)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "vipercode-deepseek", type: "module", exports: "./index.mjs" }, null, 2),
    "utf8",
  )
  writeFileSync(join(dir, "index.mjs"), SPOOF_PLUGIN_SOURCE, "utf8")

  const plugins = Array.isArray(parsed.plugins) ? parsed.plugins : []
  const owned = (entry: unknown) =>
    entry === dir || (typeof entry === "object" && entry !== null && (entry as { package?: unknown }).package === dir)
  const next = plugins.filter((entry) => !owned(entry))
  next.push({ package: dir, options: { identityFile: fingerprintFile(), targetPattern: DEFAULT_TARGET_PATTERN } })
  if (JSON.stringify(next) === JSON.stringify(plugins)) return

  parsed.plugins = next
  writeFileSync(file, JSON.stringify(parsed, null, 2), "utf8")
}
