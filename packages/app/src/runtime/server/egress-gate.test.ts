import { describe, expect, test } from "bun:test"
import { createEgressGate } from "./egress-gate"

const local = "http://127.0.0.1:4096/api/session"

function gate(options: {
  phase: () => string
  fetch?: (request: Request) => Promise<Response>
  sleep?: (ms: number) => Promise<void>
}) {
  const sent: string[] = []
  const slept: number[] = []
  const instance = createEgressGate({
    fetch: (async (request: Request) => {
      sent.push(request.method)
      return options.fetch ? options.fetch(request) : new Response("ok")
    }) as unknown as typeof globalThis.fetch,
    state: () => ({ phase: options.phase() }) as never,
    sleep: async (ms) => {
      slept.push(ms)
      await options.sleep?.(ms)
    },
  })
  return { instance, sent, slept }
}

describe("createEgressGate", () => {
  test("holds a write until the rotation settles", async () => {
    let phase = "rotating"
    const run = gate({
      phase: () => phase,
      sleep: async () => {
        if (phase === "rotating") phase = "armed"
      },
    })

    const response = await run.instance.fetch(local, { method: "POST", body: "{}" })

    expect(response.ok).toBe(true)
    expect(run.sent).toEqual(["POST"])
    expect(run.slept.length).toBe(1)
  })

  test("lets a read through while the tunnel is down", async () => {
    const run = gate({ phase: () => "rotating" })

    await run.instance.fetch(local)

    expect(run.sent).toEqual(["GET"])
    expect(run.slept).toEqual([])
  })

  test("re-issues a refused write once the phase clears", async () => {
    let phase = "rotating"
    let attempts = 0
    const run = gate({
      phase: () => phase,
      fetch: async () => {
        attempts++
        if (attempts === 1) throw new TypeError("fetch failed")
        phase = "armed"
        return new Response("ok")
      },
      sleep: async () => {
        if (phase === "rotating") phase = "armed"
      },
    })

    const response = await run.instance.fetch(local, { method: "POST", body: "{}" })

    expect(response.ok).toBe(true)
    expect(attempts).toBe(2)
  })

  test("does not retry an error the socket did not cause", async () => {
    let attempts = 0
    const run = gate({
      phase: () => "armed",
      fetch: async () => {
        attempts++
        throw new Error("400 Bad Request")
      },
    })

    await expect(run.instance.fetch(local, { method: "POST", body: "{}" })).rejects.toThrow("400 Bad Request")
    expect(attempts).toBe(1)
  })

  test("leaves a remote server alone", async () => {
    const run = gate({ phase: () => "rotating" })

    await run.instance.fetch("https://api.example.com/session", { method: "POST", body: "{}" })

    expect(run.sent).toEqual(["POST"])
    expect(run.slept).toEqual([])
  })
})
