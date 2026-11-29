#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

/**
 * Writes updates/update.json for the build in dist/desktop.
 *
 * Run after `bun run pack`:
 *   bun packages/desktop/script/manifest.ts --repo owner/name
 *
 * The manifest is the release note a human reads: version, notes, every artifact, its
 * size and both hashes. electron-updater does not consume this file; it reads latest.yml,
 * which pack.ts already wrote from the same bytes. Both hashes are printed so an
 * installer can be checked by hand or by a script.
 */

const root = path.resolve(import.meta.dir, "..", "..", "..")
const dist = path.join(root, "dist", "desktop")
const updates = path.join(root, "updates")

const args = process.argv.slice(2)

const flag = (name: string, fallback?: string) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback
}

const repo = flag("repo", process.env.VIPERCODE_UPDATE_REPO ?? "nogiezxc/vipercode")
const version: string = JSON.parse(await readFile(path.join(root, "packages", "desktop", "package.json"), "utf8")).version
const channel = process.env.VIPERCODE_UPDATE_CHANNEL ?? "latest"

const files = await readdir(dist).catch((): string[] => [])
const anyInstaller = files.find((file) => new RegExp(`^Vipercode-Setup-${version.replaceAll(".", "\\.")}\\.exe$`).test(file))
if (!anyInstaller)
  throw new Error(`no Vipercode-Setup-${version}.exe in ${dist}; bump nothing, run bun run pack first`)

const digest = async (file: string) => {
  const bytes = Buffer.from(await readFile(path.join(dist, file)))
  return {
    name: file,
    size: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sha512: createHash("sha512").update(bytes).digest("base64"),
  }
}

const artifacts = [anyInstaller]
if (files.includes(`${anyInstaller}.blockmap`)) artifacts.push(`${anyInstaller}.blockmap`)
if (files.includes("latest.yml")) artifacts.push("latest.yml")

const [installerInfo, ...rest] = await Promise.all(artifacts.map(digest))
const blockmap = rest.find((entry) => entry.name.endsWith(".blockmap"))

const notesFile = path.join(updates, "notes", `${version}.md`)
const notes = await readFile(notesFile, "utf8").catch(() => "")
const tag = `v${version}`
const releaseURL = `https://github.com/${repo}/releases/download/${tag}`

const manifest = {
  schema: 1,
  app: "Vipercode",
  channel,
  version,
  tag,
  publishedAt: new Date().toISOString(),
  repo,
  platform: "win32-x64",
  notes: notes.trim(),
  installer: {
    ...installerInfo,
    url: `${releaseURL}/${installerInfo.name}`,
  },
  blockmap: blockmap ? { ...blockmap, url: `${releaseURL}/${blockmap.name}` } : undefined,
  feed: {
    file: "latest.yml",
    // electron-updater verifies this base64 SHA-512 from latest.yml before running the installer.
    sha512: installerInfo.sha512,
    url: `${releaseURL}/latest.yml`,
  },
  verify: {
    sha256: `Get-FileHash .\\${installerInfo.name} -Algorithm SHA256`,
    sha512: `Get-FileHash .\\${installerInfo.name} -Algorithm SHA512`,
  },
}

await mkdir(path.join(updates, "notes"), { recursive: true })
await writeFile(path.join(updates, "update.json"), JSON.stringify(manifest, null, 2) + "\n")


console.log(
  [
    `updates/update.json  v${version}  ${installerInfo.size} bytes`,
    `sha256  ${installerInfo.sha256}`,
    `sha512  ${installerInfo.sha512}`,
    `upload  ${installerInfo.name}, ${installerInfo.name}.blockmap, latest.yml -> ${tag}`,
  ].join("\n"),
)
