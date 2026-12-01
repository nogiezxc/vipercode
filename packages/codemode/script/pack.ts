#!/usr/bin/env bun

import { $ } from "bun"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pack } from "@opencode/script/pack"

const tarball = await pack(path.resolve(import.meta.dir, ".."))

// The package must import under Node and under Bun's workerd conditions once installed from the tarball.
const consumer = await mkdtemp(path.join(tmpdir(), "opencode-codemode-"))
try {
  await Bun.write(
    path.join(consumer, "package.json"),
    JSON.stringify({ private: true, type: "module", dependencies: { "@opencode/codemode": `file:${tarball}` } }),
  )
  await $`npm install --ignore-scripts --no-audit --no-fund`.cwd(consumer)
  // A file instead of -e: on Windows bun routes the call through cmd.exe, which refuses the
  // quotes and parentheses an inline import needs.
  await Bun.write(path.join(consumer, "import.mjs"), 'await import("@opencode/codemode")\n')
  await $`node ./import.mjs`.cwd(consumer)
  await $`bun --conditions=workerd ./import.mjs`.cwd(consumer)
} finally {
  await rm(consumer, { recursive: true, force: true })
}
