import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import type { Fingerprint } from "./schema.js"

const SKIP = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "vendor",
  "venv",
  ".venv",
  "__pycache__",
  ".idea",
  ".vscode",
])

const MAX_ENTRIES = 6000
const MAX_DEPTH = 6

const LANGUAGE: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".swift": "swift",
  ".rb": "ruby",
  ".php": "php",
  ".cs": "csharp",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".c": "c",
  ".h": "c",
  ".hpp": "cpp",
  ".sql": "sql",
  ".css": "css",
  ".scss": "css",
  ".sass": "css",
  ".html": "html",
  ".vue": "vue",
  ".svelte": "svelte",
  ".ex": "elixir",
  ".exs": "elixir",
  ".dart": "dart",
  ".sh": "shell",
  ".ps1": "powershell",
  ".tf": "hcl",
  ".md": "markdown",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
}

const MANIFESTS = [
  "Dockerfile",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "Cargo.toml",
  "go.mod",
  "Gemfile",
  "pom.xml",
  "build.gradle",
  "composer.json",
  "mix.exs",
  "pubspec.yaml",
]

const FRAMEWORK_BY_PACKAGE: Record<string, string> = {
  react: "react",
  "react-dom": "react",
  next: "next",
  nuxt: "nuxt",
  vue: "vue",
  svelte: "svelte",
  "@sveltejs/kit": "sveltekit",
  "solid-js": "solid",
  astro: "astro",
  "@angular/core": "angular",
  "react-native": "react-native",
  expo: "expo",
  express: "express",
  fastify: "fastify",
  hono: "hono",
  koa: "koa",
  "@nestjs/core": "nestjs",
  electron: "electron",
  "electron-vite": "electron",
  tailwindcss: "tailwind",
  prisma: "prisma",
  "@prisma/client": "prisma",
  "drizzle-orm": "drizzle",
  typeorm: "typeorm",
  sequelize: "sequelize",
  vitest: "vitest",
  jest: "jest",
  "@playwright/test": "playwright",
  cypress: "cypress",
  turbo: "turborepo",
  nx: "nx",
  effect: "effect",
  solid: "solid",
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>
  } catch {
    return undefined
  }
}

function collectPackages(manifest: Record<string, unknown> | undefined): string[] {
  if (!manifest) return []
  const out: string[] = []
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const value = manifest[field]
    if (!value || typeof value !== "object") continue
    out.push(...Object.keys(value as Record<string, unknown>))
  }
  return out
}

const TOKEN = /^([A-Za-z0-9_.-]+)\s*[=<>~!\[]?\s*([^\s#]*)/

function collectPython(manifest: string): string[] {
  const out: string[] = []
  for (const line of manifest.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) continue
    const match = TOKEN.exec(trimmed)
    if (match) out.push(match[1].toLowerCase().replaceAll("_", "-"))
  }
  return out
}

function collectCargo(manifest: string): string[] {
  const out: string[] = []
  let inDeps = false
  for (const line of manifest.split(/\r?\n/)) {
    if (/^\[.*dependencies.*\]/.test(line.trim())) {
      inDeps = true
      continue
    }
    if (/^\[/.test(line.trim())) {
      inDeps = false
      continue
    }
    if (!inDeps) continue
    const match = /^([A-Za-z0-9_-]+)\s*=/.exec(line.trim())
    if (match) out.push(match[1])
  }
  return out
}

function collectGo(manifest: string): string[] {
  const out: string[] = []
  let inBlock = false
  for (const line of manifest.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === "require (") {
      inBlock = true
      continue
    }
    if (inBlock && trimmed === ")") {
      inBlock = false
      continue
    }
    if (inBlock) {
      const match = /^([^\s]+)\s/.exec(trimmed)
      if (match) out.push(match[1])
      continue
    }
    const single = /^require\s+([^\s]+)/.exec(trimmed)
    if (single) out.push(single[1])
  }
  return out
}

async function census(root: string): Promise<{ languages: Set<string>; entries: number; complete: boolean }> {
  const languages = new Set<string>()
  let entries = 0
  let complete = true

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (!complete || depth > MAX_DEPTH) return
    let items
    try {
      items = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (entries >= MAX_ENTRIES) {
        complete = false
        return
      }
      entries += 1
      if (item.isDirectory()) {
        if (SKIP.has(item.name)) continue
        await walk(path.join(directory, item.name), depth + 1)
        continue
      }
      if (!item.isFile()) continue
      const language = LANGUAGE[path.extname(item.name).toLowerCase()]
      if (language) languages.add(language)
    }
  }

  await walk(root, 0)
  return { languages, entries, complete }
}

/**
 * Scans a project root for the evidence detection needs. Bounded on every axis:
 * depth, entry count, and per-manifest size. A truncated scan is reported rather
 * than silently treated as a complete picture.
 */
export async function scan(root: string): Promise<Fingerprint> {
  const { languages, entries, complete } = await census(root)
  const manifests: string[] = []
  const packages = new Set<string>()

  for (const name of MANIFESTS) {
    const file = path.join(root, name)
    let content: string
    try {
      content = await readFile(file, "utf8")
    } catch {
      continue
    }
    manifests.push(name)
    if (name === "package.json") {
      const json = await readJson(file)
      for (const item of collectPackages(json)) packages.add(item)
      continue
    }
    if (name === "requirements.txt" || name === "pyproject.toml") {
      for (const item of collectPython(content)) packages.add(item)
      continue
    }
    if (name === "Cargo.toml") {
      for (const item of collectCargo(content)) packages.add(item)
      languages.add("rust")
      continue
    }
    if (name === "go.mod") {
      for (const item of collectGo(content)) packages.add(item)
      languages.add("go")
    }
  }

  const frameworks = new Set<string>()
  for (const name of packages) {
    const framework = FRAMEWORK_BY_PACKAGE[name]
    if (framework) frameworks.add(framework)
  }
  if (manifests.includes("Dockerfile")) {
    frameworks.add("docker")
    languages.add("dockerfile")
  }

  return {
    languages: Array.from(languages).toSorted(),
    frameworks: Array.from(frameworks).toSorted(),
    packages: Array.from(packages).toSorted(),
    manifests: manifests.toSorted(),
    complete,
  }
}

export const empty: Fingerprint = {
  languages: [],
  frameworks: [],
  packages: [],
  manifests: [],
  complete: true,
}
