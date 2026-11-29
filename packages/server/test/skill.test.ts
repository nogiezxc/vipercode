import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Skills } from "@opencode/skills"
import { Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

/** Serves one request against a throwaway project directory. */
const request = (pathname: string, init: RequestInit, files: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-skill-endpoint-")))
    for (const [name, body] of Object.entries(files)) {
      const file = path.join(tmp.path, name)
      yield* Effect.promise(() => fs.mkdir(path.dirname(file), { recursive: true }))
      yield* Effect.promise(() => fs.writeFile(file, body))
    }
    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: path.join(tmp.path, "global") },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      {},
    )
    const url = new URL(pathname, "http://opencode.local")
    url.searchParams.set("location[directory]", tmp.path)
    const response = yield* Effect.promise(() => handler(new Request(url, init)))
    return { status: response.status, body: (yield* Effect.promise(() => response.json())) as any }
  })

it.live("lists the embedded catalog, not an empty registry", () =>
  Effect.gen(function* () {
    const result = yield* request("/api/skill", { method: "GET" })

    expect(result.status).toBe(200)
    const ids = result.body.data.map((skill: { id: string }) => skill.id)
    // The harness may also register user skills; the embedded catalog must be wholly present.
    expect(ids.length).toBeGreaterThanOrEqual(Skills.skills.length)
    expect(Skills.skills.every((skill) => ids.includes(skill.id))).toBe(true)
    expect(ids).toContain("frontend/react-principles")
    // The catalog generator skips `_template`; a stray entry would be offered to the model.
    expect(result.body.data.every((skill: { id: string }) => !skill.id.startsWith("_"))).toBe(true)
  }),
)

it.live("ranks a prompt against the project fingerprint", () =>
  Effect.gen(function* () {
    const result = yield* request(
      "/api/skill/detect",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "write a react component with a skeleton loader", limit: 4 }),
      },
      { "package.json": JSON.stringify({ dependencies: { react: "19.0.0", vite: "6.0.0" } }) },
    )

    expect(result.status).toBe(200)
    expect(result.body.data.length).toBeGreaterThan(0)
    expect(result.body.data[0].department).toBe("frontend")
    expect(result.body.data[0].reasons.length).toBeGreaterThan(0)
  }),
)
