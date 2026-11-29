#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { open, readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"

// Static release check. Reads the packed artifacts and proves their structure and
// hashes without spawning the app or the bundled engine.
const root = path.resolve(import.meta.dir, "..")
const out = path.join(root, "dist/desktop")
const appDir = path.join(out, "app")
const results: Array<{ ok: boolean; name: string; detail: string }> = []
const check = (ok: boolean, name: string, detail: string) => results.push({ ok, name, detail })

const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
const version: string = pkg.version
const setupName = `Vipercode-Setup-${version}.exe`
const setup = path.join(out, setupName)

async function digest(file: string, algorithm: "sha256" | "sha512") {
  const hash = createHash(algorithm)
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("end", resolve).on("error", reject)
  })
  return hash.digest()
}

async function pe(file: string) {
  const fh = await open(file, "r")
  try {
    const dos = Buffer.alloc(0x40)
    await fh.read(dos, 0, dos.length, 0)
    if (dos.toString("latin1", 0, 2) !== "MZ") return { ok: false, detail: "no MZ header" }
    const lfanew = dos.readUInt32LE(0x3c)
    const head = Buffer.alloc(6)
    await fh.read(head, 0, head.length, lfanew)
    if (head.toString("latin1", 0, 4) !== "PE\0\0") return { ok: false, detail: "no PE signature" }
    return { ok: true, detail: `PE machine=0x${head.readUInt16LE(4).toString(16)}` }
  } finally {
    await fh.close()
  }
}

async function contains(file: string, needle: Buffer) {
  const fh = await open(file, "r")
  const chunk = Buffer.alloc(8 * 1024 * 1024)
  let offset = 0
  try {
    for (;;) {
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, offset)
      if (!bytesRead) return false
      const view = chunk.subarray(0, bytesRead)
      if (view.includes(needle)) return true
      offset += bytesRead - (needle.length - 1)
    }
    return false
  } finally {
    await fh.close()
  }
}

// asar layout: uint32 pickle size (4), uint32 header payload, uint32 header payload
// size, uint32 header json length, json bytes at 16, file data at 8 + payload size.
async function asar(file: string) {
  const fh = await open(file, "r")
  try {
    const head = Buffer.alloc(16)
    await fh.read(head, 0, head.length, 0)
    if (head.readUInt32LE(0) !== 4) throw new Error("unexpected asar pickle header")
    const payload = head.readUInt32LE(4)
    const jsonLength = head.readUInt32LE(12)
    if (jsonLength <= 0 || jsonLength > 256 * 1024 * 1024) throw new Error(`implausible asar header: ${jsonLength}`)
    const dataStart = 8 + payload
    const raw = Buffer.alloc(jsonLength)
    await fh.read(raw, 0, jsonLength, 16)
    const json = JSON.parse(raw.toString("utf8"))
    const files: string[] = []
    const walk = (node: any, prefix: string) => {
      for (const [name, value] of Object.entries<any>(node.files ?? {})) {
        const full = prefix ? `${prefix}/${name}` : name
        if (value.files) walk(value, full)
        else files.push(full)
      }
    }
    walk(json, "")
    const read = async (name: string) => {
      const node = json.files?.[name]
      if (!node || node.files || node.offset === undefined) return null
      const buffer = Buffer.alloc(node.size)
      await fh.read(buffer, 0, buffer.length, dataStart + Number(node.offset))
      return { buffer, integrity: node.integrity as { hash?: string } | undefined }
    }
    const manifest = await read("package.json")
    return { jsonLength, dataStart, json, files, manifest }
  } finally {
    await fh.close()
  }
}

const exists = async (file: string) => stat(file).then(() => true, () => false)

// ---- top-level artifacts ----
check(await exists(setup), "installer present", setupName)
const setupStat = await exists(setup) ? await stat(setup) : null
check(!!setupStat && setupStat.size > 100 * 1024 * 1024, "installer size", setupStat ? `${(setupStat.size / 1024 / 1024).toFixed(1)} MB` : "missing")
if (setupStat) {
  const shape = await pe(setup)
  check(shape.ok, "installer PE", shape.detail)
  check(await contains(setup, Buffer.from("Nullsoft", "latin1")), "installer NSIS stub", "Nullsoft marker found")
}

const blockmapName = `${setupName}.blockmap`
const blockmap = path.join(out, blockmapName)
check(await exists(blockmap), "blockmap present", blockmapName)
if (setupStat && await exists(blockmap)) {
  const raw = await readFile(blockmap)
  const json = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(raw)))
  const file = json.files?.[0]
  const sizes: number[] = Array.isArray(file?.sizes) ? file.sizes : []
  const checksums: string[] = Array.isArray(file?.checksums) ? file.checksums : []
  check(typeof file?.name === "string" && file.name.length > 0, "blockmap target", String(file?.name))
  check(sizes.length > 0 && sizes.length === checksums.length, "blockmap blocks", `${checksums.length} checksums / ${sizes.length} sizes`)
  check(sizes.reduce((sum, size) => sum + size, 0) === setupStat.size, "blockmap covers file", `${sizes.reduce((sum, size) => sum + size, 0)} bytes`)
  check(json.version === "2", "blockmap schema", String(json.version))
  const widths = new Set(checksums.map((entry: string) => entry.length))
  check(checksums.every((entry: unknown) => typeof entry === "string" && entry.length > 0) && widths.size === 1, "blockmap checksum shape", `${checksums.length} blocks, width ${[...widths].join("/")}`)
}

// ---- update feed ----
const feedPath = path.join(out, "latest.yml")
check(await exists(feedPath), "feed present", "latest.yml")
if (await exists(feedPath)) {
  const feed = await readFile(feedPath, "utf8")
  const field = (name: string) => feed.match(new RegExp(`^\\s*${name}:\\s*(.+)$`, "m"))?.[1]?.trim()
  check(field("version") === version, "feed version", String(field("version")))
  check(feed.includes(`url: ${setupName}`), "feed artifact", setupName)
  if (setupStat) {
    const sha512 = (await digest(setup, "sha512")).toString("base64")
    check(feed.includes(`sha512: ${sha512}`), "feed sha512", sha512.slice(0, 24) + "...")
    check(feed.includes(`size: ${setupStat.size}`), "feed size", String(setupStat.size))
  }
}

// ---- checksums ----
const sumsPath = path.join(out, "SHA256SUMS.txt")
check(await exists(sumsPath), "checksums present", "SHA256SUMS.txt")
if (await exists(sumsPath)) {
  const lines = (await readFile(sumsPath, "utf8")).trim().split("\n")
  const files = (await readdir(out, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name !== "SHA256SUMS.txt").map((entry) => entry.name)
  check(lines.length === files.length, "checksums coverage", `${lines.length}/${files.length} files`)
  for (const line of lines) {
    const [hash, name] = line.split(/\s+/)
    const actual = (await digest(path.join(out, name), "sha256")).toString("hex")
    check(actual === hash, `sha256 ${name}`, actual.slice(0, 16) + "...")
  }
}

// ---- unpacked app ----
const exePath = path.join(appDir, "Vipercode.exe")
check(await exists(exePath), "app executable", "app/Vipercode.exe")
if (await exists(exePath)) {
  const shape = await pe(exePath)
  check(shape.ok, "app executable PE", shape.detail)
}

const cliPath = path.join(appDir, "resources/opencode-cli.exe")
const cliVersionPath = path.join(appDir, "resources/opencode-cli.version")
check(await exists(cliPath), "engine present", "resources/opencode-cli.exe")
if (await exists(cliPath)) {
  const size = (await stat(cliPath)).size
  const shape = await pe(cliPath)
  check(shape.ok && size > 50 * 1024 * 1024, "engine PE", `${shape.detail}, ${(size / 1024 / 1024).toFixed(1)} MB`)
  check(await contains(cliPath, Buffer.from("/api/skill/detect", "utf8")), "engine route contract", "/api/skill/detect embedded")
  const bundled = await readFile(cliVersionPath, "utf8").catch(() => "")
  check(bundled.trim().length > 0, "engine version file", bundled.trim() || "missing")
  check(bundled.trim() === version, "engine version matches release", `${bundled.trim()} vs ${version}`)
}

for (const file of ["resources/community-presets.json", "resources/presets.json"]) {
  check(await exists(path.join(appDir, file)), "resource " + file, file)
}
check(!(await exists(path.join(appDir, "resources/app-update.yml"))), "no update feed in app", "app-update.yml absent")

// ---- asar ----
const asarPath = path.join(appDir, "resources/app.asar")
check(await exists(asarPath), "asar present", "resources/app.asar")
if (await exists(asarPath)) {
  const size = (await stat(asarPath)).size
  const archive = await asar(asarPath)
  check(archive.files.length > 1000, "asar entries", String(archive.files.length))
  check(archive.files.includes("out/main/index.js"), "asar main entry", "out/main/index.js")
  check(archive.files.includes("out/preload/index.cjs"), "asar preload entry", "out/preload/index.cjs")
  const manifest = archive.manifest ? JSON.parse(archive.manifest.buffer.toString("utf8")) : null
  check(!!manifest, "asar package.json", manifest ? "present" : "missing")
  if (archive.manifest?.integrity?.hash) {
    const actual = createHash("sha256").update(archive.manifest.buffer).digest("hex")
    check(actual === archive.manifest.integrity.hash, "asar manifest integrity", actual.slice(0, 16))
  }
  check(manifest?.version === version, "asar version", String(manifest?.version))
  check(manifest?.main === "./out/main/index.js", "asar main field", String(manifest?.main))
  check(size > 50 * 1024 * 1024, "asar size", `${(size / 1024 / 1024).toFixed(1)} MB`)
  const maps = archive.files.filter((file) => file.endsWith(".map"))
  const decls = archive.files.filter((file) => file.endsWith(".d.ts"))
  check(maps.length === 0, "no source maps", String(maps.length))
  check(decls.length === 0, "no declarations", String(decls.length))
  const native = await exists(path.join(appDir, "resources/app.asar.unpacked/node_modules/@lydell/node-pty-win32-x64/prebuilds/win32-x64/conpty.node"))
  check(native, "native pty unpacked", "conpty.node")
}

// ---- report ----
const width = Math.max(...results.map((item) => item.name.length))
for (const item of results) console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name.padEnd(width)}  ${item.detail}`)
const failed = results.filter((item) => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exit(1)
