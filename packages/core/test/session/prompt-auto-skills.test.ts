import { describe, expect, test } from "bun:test"
import { automaticSkills } from "@opencode/core/session/prompt"

describe("automaticSkills", () => {
  test("software wording loads Code Mode agents", () => {
    const ids = automaticSkills("fix the react component build error").map((item) => String(item.id))
    expect(ids).toContain("code-mode-agents")
    expect(ids.length).toBeLessThanOrEqual(2)
  })

  test("a web task also reads as software work", () => {
    const ids = automaticSkills("check this landing page in the browser").map((item) => String(item.id))
    expect(ids).toContain("code-mode-agents")
  })

  test("ordinary conversation does not load it", () => {
    const ids = automaticSkills("write a short birthday note for my friend").map((item) => item.id)
    expect(ids).not.toContain("code-mode-agents")
  })

  test("never returns more than the two-skill budget", () => {
    const ids = automaticSkills("build a react typescript website and test the api with playwright").map((item) => item.id)
    expect(ids.length).toBeLessThanOrEqual(2)
  })
})