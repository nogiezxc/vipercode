import { describe, expect, test } from "bun:test"
import { automaticSkills } from "@opencode/core/session/prompt"

describe("automaticSkills", () => {
  test("software wording loads Code Mode agents", () => {
    const ids = automaticSkills("fix the react component build error").map((item) => String(item.id))
    expect(ids).toContain("code-mode-agents")
    expect(ids.length).toBeLessThanOrEqual(4)
  })

  test("a web task also reads as software work", () => {
    const ids = automaticSkills("check this landing page in the browser").map((item) => String(item.id))
    expect(ids).toContain("code-mode-agents")
  })

  test("ordinary conversation still carries it", () => {
    const ids = automaticSkills("write a short birthday note for my friend").map((item) => String(item.id))
    expect(ids).toContain("code-mode-agents")
  })

  test("it is always the first attachment, never crowded out", () => {
    const ids = automaticSkills("build a react typescript website and test the api with playwright").map((item) => String(item.id))
    expect(ids[0]).toBe("code-mode-agents")
  })

  test("a typed reference wins over the score threshold", () => {
    const ids = automaticSkills("use @impeccable for this screen").map((item) => String(item.id))
    expect(ids).toContain("impeccable")
  })

  test("the two broad built-ins never auto-attach", () => {
    const ids = automaticSkills("use @opencode and @report here").map((item) => String(item.id))
    expect(ids).not.toContain("opencode")
    expect(ids).not.toContain("report")
  })

  test("never returns more than the four-skill budget", () => {
    const ids = automaticSkills("build a react typescript website and test the api with playwright").map((item) => item.id)
    expect(ids.length).toBeLessThanOrEqual(4)
  })
})