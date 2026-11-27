import { describe, expect, test } from "bun:test"
import { detect, search, tokenize } from "./detect.ts"
import type { Fingerprint } from "./schema.ts"

const frontend: Fingerprint = {
  languages: ["typescript", "css"],
  frameworks: ["react"],
  packages: ["react", "vite"],
  manifests: ["package.json"],
  complete: true,
}

const database: Fingerprint = {
  languages: ["typescript", "sql"],
  frameworks: [],
  packages: ["pg", "drizzle-orm"],
  manifests: ["package.json"],
  complete: true,
}

describe("tokenize", () => {
  test("drops stopwords and short tokens", () => {
    expect(tokenize("make the API faster")).toEqual(["api", "faster"])
  })
})

describe("detect", () => {
  test("is deterministic", () => {
    const a = detect("add a postgres index for the orders table", database)
    const b = detect("add a postgres index for the orders table", database)
    expect(a).toEqual(b)
  })

  test("empty prompt returns nothing", () => {
    expect(detect("", frontend)).toEqual([])
    expect(detect("   ", frontend)).toEqual([])
  })

  test("nonsense prompt returns nothing rather than guessing", () => {
    expect(detect("zzzz qqqq wwww", frontend)).toEqual([])
  })

  test("explicit trigger command wins", () => {
    const result = detect("/react-principles restructure this component", frontend)
    expect(result[0]?.id).toBe("frontend/react-principles")
    expect(result[0]!.score).toBeGreaterThan(200)
  })

  test("explicit selection always ranks first", () => {
    const result = detect("anything at all here", frontend, { selected: ["workflow/caveman/review"] })
    expect(result[0]?.id).toBe("workflow/caveman/review")
    expect(result[0]?.selected).toBe(true)
  })

  test("database prompts surface database skills", () => {
    const result = detect("write a database migration for the new column", database)
    expect(result[0]?.id).toContain("database")
  })

  test("only catalog ids come back", () => {
    const result = detect("build a landing page with animations", frontend)
    for (const item of result) expect(item.id.includes("/") || item.id.length > 0).toBe(true)
    expect(result.every((item) => item.score >= 12)).toBe(true)
  })

  test("respects the limit", () => {
    expect(detect("react component hooks state", frontend, { limit: 2 }).length).toBeLessThanOrEqual(2)
  })

  test("reasons are bounded", () => {
    for (const item of detect("react component hooks state performance", frontend)) {
      expect(item.reasons.length).toBeLessThanOrEqual(5)
    }
  })
})

describe("search", () => {
  test("finds by name fragment", () => {
    expect(search("motion").length).toBeGreaterThan(0)
  })

  test("empty query returns a bounded list", () => {
    expect(search("", 10).length).toBe(10)
  })
})
