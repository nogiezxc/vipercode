/**
 * The provider check.
 *
 * A new exit address is only worth keeping if the provider that refused the last
 * request accepts the next one from it. This module asks exactly that question with the
 * smallest request the free lane allows: one token, no stream, through the lane's own
 * proxy. The answer is one of three: the address works, the address is still limited, or
 * the probe could not tell â€” and only the middle answer costs the address.
 *
 * The probe judges the WARP exit alone. A saved provider key or a spoofed client identity
 * would make the verdict about the account and keep every new address on the same allowance.
 * The sidecar still cycles its identity; this check never borrows it.
 */
import { request as httpRequest } from "node:http"
import { connect as tlsConnect } from "node:tls"

/** What one probe of the provider concluded about the address it left from. */
export type ProviderStatus = "ok" | "limited" | "unknown"

/** Whether a refusal names the exit that asked or the identity riding it. */
export type ProviderScope = "exit" | "identity"

export type ProviderVerdict = {
  readonly status: ProviderStatus
  /** `exit`: the address is refused, a rotation can clear it. `identity`: the allowance follows the client. */
  readonly scope: ProviderScope
  readonly ip: string
  readonly model: string
  /** The HTTP status the provider answered, or 0 when the request never landed. */
  readonly code: number
  readonly at: number
  /** The provider's own words when it refused; empty when it accepted. */
  readonly detail: string
  /**
   * Milliseconds parsed from `Retry-After`, or 0 when the provider named no window. Kept
   * for diagnostics; it never decides whether the hunt continues.
   *
   * The live gateway often answers with a long window. It still describes the address that
   * asked, so the value stays on the verdict for display and the hunt moves to the next exit.
   */
  readonly retryAfterMs: number
}

/** Probe target â€” empty means no provider is configured and verification is skipped. */
export type ProviderConfig = {
  readonly endpoint: string
  readonly key: string
  readonly model: string
}

/** A configured probe; empty strings mean the provider lane is off. */
export type ProviderOptions = {
  readonly timeoutMs: number
  readonly model: string
  readonly key: string
  /** WARP's local HTTP proxy. The target URL is `config.endpoint`, never this value. */
  readonly proxy: string
}

const AGENT = "vipercode/1.0 (+egress provider probe)"
/** One token is enough to be told a limit applies. */
const MAX_TOKENS = 1
/** A body longer than this is truncated; only the error type at the front matters. */
const MAX_BODY = 4_000

/** Wording that means something refused the request rather than the request being wrong. */
const LIMITED_PATTERNS: readonly RegExp[] = [
  /FreeUsageLimitError/i,
  /GoUsageLimitError/i,
  /BudgetLimitError/i,
  /free usage limit/i,
  /free allowance is not per[- ]?exit/i,
  /account[- ]?scoped/i,
  /per[- ]?account/i,
  /workspace (?:cap|limit)/i,
  /usage limit/i,
  /quota (?:exceeded|exhausted|reached)/i,
  /out of (?:credits|requests)/i,
  /today's free messages/i,
  /rate[ _-]?limit(?:ed)?/i,
  /too many requests/i,
]

/**
 * Wording that says the *identity* is spent, not the exit.
 *
 * The gateway says this in its own body: `FreeUsageLimitError`, the Go and workspace caps,
 * and the sentence "the free allowance is not per-exit" all describe an allowance attached to
 * the client fingerprint. `identity.ts` cycles that fingerprint; a new WARP address does not
 * touch it. Burning the address on this verdict is how every rotation used to end in Fault,
 * with the pool spent and the allowance unchanged.
 */
const IDENTITY_PATTERNS: readonly RegExp[] = [
  /FreeUsageLimitError/i,
  /GoUsageLimitError/i,
  /BudgetLimitError/i,
  /free usage limit/i,
  /free allowance is not per[- ]?exit/i,
  /account[- ]?scoped/i,
  /per[- ]?account/i,
  /workspace (?:cap|limit)/i,
  /usage limit/i,
  /quota (?:exceeded|exhausted|reached)/i,
  /out of (?:credits|requests)/i,
  /today's free messages/i,
  /resets? (?:at|in|on)\b/i,
]

/** A refusal that names no identity is a plain route limiter, and the exit owns it. */
export function refusalScope(body: string): ProviderScope {
  return IDENTITY_PATTERNS.some((pattern) => pattern.test(body)) ? "identity" : "exit"
}

/**
 * Read an answer as a verdict.
 *
 * Order matters: a 429 with `FreeUsageLimitError` is limited, a 429 with nothing is
 * still limited, and a 200 that is not a completion (a captive portal, a challenge page)
 * is unknown â€” accepting it would spend a rotation on an address that cannot serve a
 * request, and scrapping it would throw away an address that might be fine.
 */
/**
 * Read `Retry-After` as milliseconds. The header is either a delta in seconds or an HTTP
 * date; both shapes show up on this gateway. Anything unreadable is 0, which the gate
 * treats as "no window named" rather than as an instant reset.
 */
export function parseRetryAfter(value: string | undefined): number {
  if (!value) return 0
  const text = value.trim()
  if (!text) return 0

  const seconds = Number(text)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000)

  const at = Date.parse(text)
  if (Number.isFinite(at)) return Math.max(0, at - Date.now())

  return 0
}
export function parseProviderVerdict(input: {
  readonly status: number
  readonly body: string
  readonly ip: string
  readonly model: string
  readonly at?: number
  /** Raw `Retry-After` header, when the provider sent one. */
  readonly retryAfter?: string
}): ProviderVerdict {
  const at = input.at ?? Date.now()
  const body = input.body.slice(0, MAX_BODY)
  const detail = refusalSentence(body)
  const accepted = input.status >= 200 && input.status < 300
  const retryAfterMs = parseRetryAfter(input.retryAfter)
  const scope = refusalScope(body)

  // Only a refusal can name a limit. A 200 completion is one token of the model's output,
  // and that output may itself contain the words "usage limit" â€” reading it as a refusal
  // would scrap an address the provider just served.
  if (!accepted && LIMITED_PATTERNS.some((pattern) => pattern.test(body))) {
    return { status: "limited", scope, ip: input.ip, model: input.model, code: input.status, at, detail, retryAfterMs }
  }

  if (input.status === 429) {
    return { status: "limited", scope, ip: input.ip, model: input.model, code: input.status, at, detail: detail || "429", retryAfterMs }
  }

  if (accepted) {
    // A completion carries `choices` on chat routes and `output` on responses routes.
    if (/"choices"|"output"|"id"\s*:/.test(body)) {
      return { status: "ok", scope: "exit", ip: input.ip, model: input.model, code: input.status, at, detail: "", retryAfterMs: 0 }
    }
    return { status: "unknown", scope: "exit", ip: input.ip, model: input.model, code: input.status, at, detail: "unexpected body", retryAfterMs: 0 }
  }

  if (input.status === 401 || input.status === 403) {
    return {
      status: "unknown",
      scope: "exit",
      ip: input.ip,
      model: input.model,
      code: input.status,
      at,
      detail: "provider rejected the probe credentials (" + input.status + ")",
      retryAfterMs: 0,
    }
  }

  return {
    status: "unknown",
    scope: "exit",
    ip: input.ip,
    model: input.model,
    code: input.status,
    at,
    detail: input.status === 0 ? detail || "request did not land" : "HTTP " + input.status + ": " + detail,
    retryAfterMs: 0,
  }
}

function firstLine(body: string) {
  return body.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 200) ?? ""
}

/**
 * The provider's own sentence, not its JSON envelope.
 *
 * The gateway answers refusals with `{"type":"error","error":{"message":...}}`. Slicing the
 * body to 200 characters kept the braces and dropped the sentence, so the egress block read
 * `held: {"type":"error","error"...` and said nothing about why. The envelope is parsed
 * first; a plain-text body is used as-is.
 */
export function refusalSentence(body: string): string {
  const text = body.trim()
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: unknown } | string
        message?: unknown
        detail?: unknown
      }
      const nested = typeof parsed.error === "object" ? parsed.error?.message : parsed.error
      const sentence = [nested, parsed.message, parsed.detail].find(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      )
      if (sentence) return sentence.trim().slice(0, 200)
    } catch {
      // A truncated body is not JSON; fall through to the first line.
    }
  }
  return firstLine(text)
}

/** Exact body for the smallest provider verdict. It carries no client identity. */
export function providerBody(model: string): string {
  return JSON.stringify({
    model,
    messages: [{ role: "user", content: "ping" }],
    max_tokens: MAX_TOKENS,
    stream: false,
  })
}

/** The exact headers a plain probe sends. Exported so the address-only contract is testable. */
export function providerHeaders(key: string): ReadonlyArray<readonly [string, string]> {
  const headers: Array<readonly [string, string]> = [
    ["content-type", "application/json"],
    ["accept", "application/json"],
    ["user-agent", AGENT],
  ]

  // The egress probe asks about the address. A bearer would make the answer about the
  // account behind the key and keep every new exit parked on the same allowance.
  if (key) headers.splice(1, 0, ["authorization", "Bearer " + key])

  return headers
}

/**
 * Ask the provider whether this address may use it. `options.proxy` is the WARP local
 * proxy; `config.endpoint` is the provider URL. Never rejects: a probe that cannot answer
 * is a verdict of `unknown`, not an exception the rotation loop has to catch.
 */
export async function providerProbe(
  config: ProviderConfig,
  ip: string,
  options: ProviderOptions,
): Promise<ProviderVerdict> {
  const model = options.model || config.model || ""
  const body = providerBody(model)
  // A generation is slower than a trace fetch; the probe gets twice the lane's budget so a
  // healthy WARP circuit is not called broken for being slow.
  const timeoutMs = Math.min(12_000, Math.max(3_000, options.timeoutMs))
  const key = options.key || config.key
  const headers = providerHeaders(key)

  const answer = options.proxy
    ? await postViaProxy(options.proxy, config.endpoint, body, headers, timeoutMs)
    : await postDirect(config.endpoint, body, headers, timeoutMs)

  return parseProviderVerdict({ status: answer.status, body: answer.body, ip, model, retryAfter: answer.retryAfter })
}

type Answer = { readonly status: number; readonly body: string; readonly retryAfter?: string }

/**
 * curl drives the WARP local proxy without a dispatcher, the same way the trace probe does.
 */
/** The exact curl argument vector. Exported so the proxy and target cannot be swapped. */
export function providerCurlArgs(input: {
  readonly proxy: string
  readonly target: string
  readonly body: string
  readonly headers: ReadonlyArray<readonly [string, string]>
  readonly seconds: number
}): string[] {
  return [
    "--silent",
    "--show-error",
    "--max-time",
    String(input.seconds),
    // An empty no-proxy list keeps loopback out of the bypass, so the lane is used.
    "--noproxy",
    "",
    "--proxy",
    input.proxy,
    "--request",
    "POST",
    ...input.headers.flatMap(([name, value]) => ["--header", name + ": " + value]),
    "--data-raw",
    input.body,
    // The status is appended after a newline the body cannot fake at the end.
    "--write-out",
    "\n%{http_code}",
    input.target,
  ]
}

/**
 * POST through the WARP local proxy using Node's own HTTP stack.
 *
 * This deliberately does not shell out to curl. Against `opencode.ai`, curl's TLS and
 * header fingerprint is answered by Cloudflare with a bare `400` and an empty body, while
 * the same request over Node's stack gets the provider's real answer (a `429` carrying
 * `FreeUsageLimitError`). A probe that reads `400` concludes "unknown", and an unknown
 * verdict is published as a usable exit â€” so every refused address looked like a working
 * rotation until the very next request hit the limit again. The verdict has to come from
 * the same kind of client the sidecar uses, or it is not a verdict at all.
 *
 * The proxy is spoken to in CONNECT form: open a tunnel to the target host, then run TLS
 * over it. That is the one path a local HTTP proxy exposes for HTTPS targets.
 */
async function postViaProxy(
  proxy: string,
  target: string,
  body: string,
  headers: ReadonlyArray<readonly [string, string]>,
  timeoutMs: number,
): Promise<Answer> {
  let url: URL
  let proxyUrl: URL
  try {
    url = new URL(target)
    proxyUrl = new URL(proxy)
  } catch (error) {
    return Promise.resolve({ status: 0, body: error instanceof Error ? error.message : String(error) })
  }
  const host = url.hostname
  const port = url.port || "443"
  const path = url.pathname + url.search

  return new Promise<Answer>((resolve) => {
    let settled = false
    const done = (answer: Answer) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(answer)
    }

    let tunnel: ReturnType<typeof tlsConnect> | null = null
    const timer = setTimeout(() => {
      tunnel?.destroy()
      connect.destroy()
      done({ status: 0, body: "timed out after " + Math.round(timeoutMs / 1000) + "s" })
    }, timeoutMs)

    const connect = httpRequest({
      host: proxyUrl.hostname,
      port: Number(proxyUrl.port || 80),
      method: "CONNECT",
      path: host + ":" + port,
      headers: { host: host + ":" + port },
    })

    connect.on("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        return done({ status: 0, body: "proxy CONNECT answered " + response.statusCode })
      }

      const tls = tlsConnect({ socket, servername: host }, () => {
        const lines = [
          "POST " + path + " HTTP/1.1",
          "Host: " + host,
          ...headers.map(([name, value]) => name + ": " + value),
          "Content-Length: " + Buffer.byteLength(body),
          "Connection: close",
          "",
          "",
        ]
        tls.write(lines.join("\r\n") + body)
      })

      tunnel = tls
      let raw = ""
      tls.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")))
      tls.on("end", () => done(parseRawResponse(raw)))
      tls.on("error", (error: Error) => done({ status: 0, body: error.message }))
    })

    connect.on("error", (error: Error) => done({ status: 0, body: error.message }))
    connect.end()
  })
}

/** Split a raw HTTP/1.1 response into its status and body. */
export function parseRawResponse(raw: string): Answer {
  const split = raw.indexOf("\r\n\r\n")
  if (split < 0) return { status: 0, body: raw.slice(0, MAX_BODY) }
  const head = raw.slice(0, split)
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1] ?? 0)
  // The refusal window rides on the header, so it has to survive this split or the gate
  // can only ever see "limited" and never "limited until when".
  const retryAfter = /^retry-after:\s*(.+)$/im.exec(head)?.[1]?.trim()
  return {
    status: Number.isFinite(status) ? status : 0,
    body: raw.slice(split + 4).slice(0, MAX_BODY),
    retryAfter,
  }
}

async function postDirect(
  endpoint: string,
  body: string,
  headers: ReadonlyArray<readonly [string, string]>,
  timeoutMs: number,
): Promise<Answer> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: Object.fromEntries(headers),
      body,
      signal: controller.signal,
      cache: "no-store",
    })
    return {
      status: response.status,
      body: (await response.text()).slice(0, MAX_BODY),
      retryAfter: response.headers.get("retry-after") ?? undefined,
    }
  } catch (error) {
    return { status: 0, body: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}

/** Separate the body from the status curl appended after the final newline. */
export function splitStatus(stdout: string): Answer {
  const index = stdout.lastIndexOf("\n")
  if (index < 0) return { status: 0, body: stdout }
  const status = Number(stdout.slice(index + 1).trim())
  return {
    status: Number.isFinite(status) ? status : 0,
    body: stdout.slice(0, index).slice(0, MAX_BODY),
  }
}