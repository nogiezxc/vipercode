import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { scan } from "./fingerprint.ts"

const roots: string[] = []

async function fixture(files: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), "skills-fingerprint-"))
  roots.push(root)
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe("scan", () => {
  test("reads package.json dependencies and devDependencies", async () => {
    const root = await fixture({
      "package.json": JSON.stringify({ dependencies: { react: "^19.0.0" }, devDependencies: { vitest: "^2.0.0" } }),
      "src/app.tsx": "export const App = () => null",
    })
    const result = await scan(root)
    expect(result.packages).toContain("react")
    expect(result.packages).toContain("vitest")
    expect(result.frameworks).toContain("react")
    expect(result.languages).toContain("typescript")
    expect(result.manifests).toContain("package.json")
    expect(result.complete).toBe(true)
  })

  test("skips node_modules", async () => {
    const root = await fixture({
      "package.json": "{}",
      "node_modules/left-pad/index.js": "module.exports = 1",
    })
    const result = await scan(root)
    expect(result.languages).not.toContain("javascript")
  })

  test("reads go.mod requirements", async () => {
    const root = await fixture({
      "go.mod": "module example.com/x\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.0\n)\n",
      "main.go": "package main",
    })
    const result = await scan(root)
    expect(result.languages).toContain("go")
    expect(result.packages).toContain("github.com/gin-gonic/gin")
  })

  test("reads requirements.txt", async () => {
    const root = await fixture({ "requirements.txt": "django==5.0\npytest>=8\n" })
    const result = await scan(root)
    expect(result.packages).toContain("django")
    expect(result.packages).toContain("pytest")
  })

  test("a missing directory yields an empty, complete fingerprint", async () => {
    const result = await scan(path.join(tmpdir(), "skills-fingerprint-does-not-exist"))
    expect(result.languages).toEqual([])
    expect(result.complete).toBe(true)
  })
})
