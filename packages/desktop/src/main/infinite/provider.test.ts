import { describe, expect, test } from "bun:test"
import { parseProviderVerdict, parseRawResponse, parseRetryAfter, providerBody, providerCurlArgs, providerHeaders, splitStatus } from "./provider"

const base = { ip: "203.0.113.9", model: "deepseek-v4.1-flash-free", at: 1 }

describe("parseProviderVerdict", () => {
  test("a free usage limit in a 429 is limited", () => {
    const body = JSON.stringify({
      type: "error",
      error: {
        type: "FreeUsageLimitError",
        message: "Free usage limit reached. Free models work in OpenCode",
      },
    })
    const verdict = parseProviderVerdict({ ...base, status: 429, body })
    expect(verdict.status).toBe("limited")
    // The free lane counts per internet address: a new WARP exit clears it.
    expect(verdict.scope).toBe("exit")
  })

  test("a 429 with no body is still limited, and the exit owns it", () => {
    const verdict = parseProviderVerdict({ ...base, status: 429, body: "" })
    expect(verdict.status).toBe("limited")
    expect(verdict.scope).toBe("exit")
  })

  test("a bare rate limit names the route, not the account", () => {
    const body = '{"error":{"message":"Too many requests"}}'
    const verdict = parseProviderVerdict({ ...base, status: 429, body })
    expect(verdict.status).toBe("limited")
    expect(verdict.scope).toBe("exit")
  })

  test("a chat completion is accepted", () => {
    const body = JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, message: { content: "p" } }] })
    expect(parseProviderVerdict({ ...base, status: 200, body }).status).toBe("ok")
  })

  test("a completion that merely mentions a limit is still accepted", () => {
    const body = JSON.stringify({ id: "cmpl_2", choices: [{ message: { content: "usage limit" } }] })
    expect(parseProviderVerdict({ ...base, status: 200, body }).status).toBe("ok")
  })

  test("a 200 that is not a completion is unknown, not accepted", () => {
    expect(parseProviderVerdict({ ...base, status: 200, body: "<html>challenge</html>" }).status).toBe("unknown")
  })

  test("a rejected key is unknown: the address may be fine", () => {
    expect(parseProviderVerdict({ ...base, status: 401, body: '{"error":"invalid key"}' }).status).toBe("unknown")
  })

  test("a provider fault is unknown: it names no address", () => {
    expect(parseProviderVerdict({ ...base, status: 503, body: "upstream down" }).status).toBe("unknown")
  })

  test("a request that never landed is unknown", () => {
    const verdict = parseProviderVerdict({ ...base, status: 0, body: "timed out after 16s" })
    expect(verdict.status).toBe("unknown")
    expect(verdict.detail).toContain("timed out")
  })

  test("the limit wins over the status: a 400 carrying the type is limited", () => {
    const body = '{"error":{"type":"GoUsageLimitError","message":"Go usage limit exceeded"}}'
    expect(parseProviderVerdict({ ...base, status: 400, body }).status).toBe("limited")
  })

  test("an account-scoped refusal is limited even when the status is not 429", () => {
    const body = '{"error":{"message":"the free allowance is not per-exit"}}'
    const verdict = parseProviderVerdict({ ...base, status: 400, body })
    expect(verdict.status).toBe("limited")
    expect(verdict.scope).toBe("identity")
  })

  test("a Go account cap is identity-scoped", () => {
    const body = '{"error":{"type":"GoUsageLimitError","message":"Go usage limit exceeded"}}'
    expect(parseProviderVerdict({ ...base, status: 429, body }).scope).toBe("identity")
  })
})

const IDENTITY_FIELDS = [
  "client_id",
  "session_id",
  "thread_id",
  "request_id",
  "prompt_cache_key",
  "promptCacheKey",
  "org_id",
  "orgId",
  "project_id",
  "projectId",
]

const IDENTITY_HEADERS = [
  "client-id",
  "x-client",
  "x-client-name",
  "x-client-request-id",
  "session-id",
  "thread-id",
  "x-opencode-session-id",
  "x-session-affinity",
  "x-opencode-session",
  "x-opencode-client",
  "x-org-id",
  "x-opencode-org-id",
  "x-opencode-project",
]

describe("address-only probe", () => {
  test("the probe body carries no DeepSeek client identity", () => {
    const body = JSON.parse(providerBody("deepseek-v4.1-flash-free"))
    expect(body.model).toBe("deepseek-v4.1-flash-free")
    expect(body.messages).toEqual([{ role: "user", content: "ping" }])
    for (const field of IDENTITY_FIELDS) expect(body[field]).toBeUndefined()
  })

  test("a key stays a bearer but no account identity rides with it", () => {
    const map = new Map(providerHeaders("key-1"))
    expect(map.get("authorization")).toBe("Bearer key-1")
    expect(map.get("user-agent")).toContain("vipercode")
    for (const name of IDENTITY_HEADERS) expect(map.has(name)).toBe(false)
  })

  test("the keyless probe omits bearer and identity headers", () => {
    const map = new Map(providerHeaders(""))
    expect(map.has("authorization")).toBe(false)
    for (const name of IDENTITY_HEADERS) expect(map.has(name)).toBe(false)
  })
})

describe("providerCurlArgs", () => {
  test("the WARP proxy is an option and the DeepSeek URL is the request target", () => {
    const args = providerCurlArgs({
      proxy: "http://127.0.0.1:40000",
      target: "https://opencode.ai/inference/openai/v1/chat/completions",
      body: "{}",
      headers: [["content-type", "application/json"]],
      seconds: 12,
    })

    expect(args[args.indexOf("--proxy") + 1]).toBe("http://127.0.0.1:40000")
    expect(args.at(-1)).toBe("https://opencode.ai/inference/openai/v1/chat/completions")
  })
})

describe("splitStatus", () => {
  test("separates the body from the appended status", () => {
    expect(splitStatus('{"ok":true}\n200')).toEqual({ status: 200, body: '{"ok":true}' })
  })

  test("keeps a body that itself ends in newlines", () => {
    expect(splitStatus('{"a":1}\n\n429')).toEqual({ status: 429, body: '{"a":1}\n' })
  })

  test("an answer with no status line reads as not landed", () => {
    expect(splitStatus("nothing here")).toEqual({ status: 0, body: "nothing here" })
  })
})

describe("parseRetryAfter", () => {
  test("a delta in seconds becomes milliseconds", () => {
    // This is the exact header the live free lane answers with.
    expect(parseRetryAfter("59536")).toBe(59_536_000)
  })

  test("an HTTP date becomes the wait until that moment", () => {
    const at = new Date(Date.now() + 60_000).toUTCString()
    const wait = parseRetryAfter(at)
    expect(wait).toBeGreaterThan(50_000)
    expect(wait).toBeLessThanOrEqual(60_000)
  })

  test("a missing or unreadable header names no window", () => {
    expect(parseRetryAfter(undefined)).toBe(0)
    expect(parseRetryAfter("")).toBe(0)
    expect(parseRetryAfter("soon")).toBe(0)
  })
})

describe("parseRawResponse", () => {
  test("the refusal window survives the header split", () => {
    const raw = [
      "HTTP/1.1 429 Too Many Requests",
      "Date: Sat, 28 Nov 2026 07:27:44 GMT",
      "Retry-After: 59536",
      "Cf-Placement: remote-IAD",
      "",
      '{"type":"error","error":{"type":"FreeUsageLimitError"}}',
    ].join("\r\n")
    const answer = parseRawResponse(raw)
    expect(answer.status).toBe(429)
    expect(answer.retryAfter).toBe("59536")
    expect(parseRetryAfter(answer.retryAfter)).toBe(59_536_000)
  })

  test("a response with no retry-after names none", () => {
    const answer = parseRawResponse("HTTP/1.1 200 OK\r\n\r\n{\"choices\":[]}")
    expect(answer.retryAfter).toBeUndefined()
  })
})
