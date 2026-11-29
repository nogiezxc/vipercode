import { describe, expect, test } from "bun:test"
import { departments, get, resolve, skills } from "./catalog.js"

describe("embedded catalog", () => {
  test("is not empty", () => {
    expect(skills.length).toBeGreaterThan(300)
    expect(departments.length).toBeGreaterThan(5)
  })

  test("ids are unique and path-shaped", () => {
    const ids = new Set(skills.map((skill) => skill.id))
    expect(ids.size).toBe(skills.length)
    for (const skill of skills) {
      expect(skill.id).toBe(skill.id.trim())
      expect(skill.id).not.toContain("\\")
      expect(skill.id).not.toMatch(/^\./)
    }
  })

  test("every entry carries the fields detection needs", () => {
    for (const skill of skills) {
      expect(skill.name.length).toBeGreaterThan(0)
      expect(skill.department.length).toBeGreaterThan(0)
      expect(skill.description.length).toBeGreaterThan(20)
      expect(skill.body.length).toBeGreaterThan(0)
      expect(Array.isArray(skill.antiPatterns)).toBe(true)
    }
  })

  test("departments cover every entry", () => {
    const declared = new Set(departments)
    for (const skill of skills) expect(declared.has(skill.department)).toBe(true)
  })

  test("lookup by id and by name", () => {
    const first = skills[0]
    expect(get(first.id)?.name).toBe(first.name)
    expect(resolve(first.id)?.id).toBe(first.id)
    expect(resolve("no-such-skill")).toBeUndefined()
  })
})
