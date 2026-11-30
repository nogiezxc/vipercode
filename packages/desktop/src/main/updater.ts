import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import path from "node:path"
import { app } from "electron"
import log from "electron-log/main.js"
// electron-updater is CommonJS and defines `autoUpdater` through a getter on `exports`, which Node's
// named-export detection cannot see. A named ESM import of it throws at module load and takes the
// whole main bundle with it, so read the property off the module object instead.
import updater from "electron-updater"
import type { ProgressInfo, UpdateInfo } from "electron-updater"
import type { UpdateStatus } from "../shared/ipc-rpc/updates"
import { UpdateChanged } from "../shared/ipc-rpc/events"
import { emitIpcEvent } from "./ipc-events"
import { getMainWindows } from "./windows"

const { autoUpdater } = updater

// The shell updates from this repository's own GitHub releases. The bundled CLI keeps updating through
// OpenCode on its own schedule: this feed carries packages/desktop only, never the engine.
//
// electron-updater reads its feed from resources/app-update.yml, which pack.ts writes only when
// VIPERCODE_UPDATE_REPO names a repository. No file, no updater: a dev checkout or a fork that never set
// the variable stays silent instead of polling someone else's release page.
const POLL_MS = 4 * 60 * 60 * 1000
const FIRST_CHECK_MS = 5_000

let status: UpdateStatus = { state: "idle" }
let started = false
// The installer electron-updater downloaded, kept so an install can prove the bytes still exist.
let downloaded: string | undefined
// Unpacking the next build beside the install takes a few seconds after the download. The install
// waits for it, then swaps directories instead of extracting 700 MB while the window is gone.
let staging: Promise<boolean> | undefined

export function updaterState() {
  return status
}

function publish(next: UpdateStatus) {
  status = next

  for (const win of getMainWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue
    emitIpcEvent(win.webContents, new UpdateChanged({ status: next }))
  }
}

function feedPresent() {
  return app.isPackaged && existsSync(path.join(process.resourcesPath, "app-update.yml"))
}

/** Short plain-text release notes: electron-updater hands over markdown, sometimes as per-version entries. */
function releaseNotes(info: UpdateInfo) {
  const value = info.releaseNotes

  if (!value) return undefined

  const text =
    typeof value === "string"
      ? value
      : value
          .map((entry) => entry.note ?? "")
          .filter(Boolean)
          .join("\n\n")

  const trimmed = text.replace(/<[^>]+>/g, "").trim()

  return trimmed ? trimmed.slice(0, 4_000) : undefined
}

/**
 * True when `candidate` is a later release than `current`.
 *
 * The private feed keeps the newest published release, which is not always the newest installed
 * build: a local installer can be ahead of the release page, and a cached download can outlive the
 * version that fetched it. Installing that file would roll the app backwards, so nothing that is
 * not strictly newer is ever offered, downloaded or staged.
 */
function isNewer(candidate: string, current: string) {
  const parse = (value: string) => value.split("-")[0]!.split(".").map((part) => Number.parseInt(part, 10) || 0)
  const left = parse(candidate)
  const right = parse(current)

  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const next = left[index] ?? 0
    const now = right[index] ?? 0

    if (next !== now) return next > now
  }

  return false
}

function available(info: UpdateInfo): UpdateStatus {
  const notes = releaseNotes(info)
  // `optionalKey` rejects an explicit undefined, so the key is omitted instead of set to undefined.
  return notes ? { state: "available", version: info.version, notes } : { state: "available", version: info.version }
}

function downloading(version: string | undefined, percent: number): UpdateStatus {
  return version === undefined ? { state: "downloading", percent } : { state: "downloading", version, percent }
}

function failed(error: string): UpdateStatus {
  return status.version === undefined ? { state: "error", error } : { state: "error", version: status.version, error }
}

/** Logs the cause with its stack and returns the one line the update sheet shows. */
function failure(context: string, cause: unknown): UpdateStatus {
  const error = cause instanceof Error ? cause : new Error(String(cause))
  log.error(`updater: ${context}`, { message: error.message, stack: error.stack })
  return failed(error.message || "The update failed. Open the log for details.")
}

/**
 * Runs the downloaded installer with `--stage`, which unpacks the next build beside the install
 * directory and exits without touching the current one. The install then renames that directory
 * into place, so the window is gone for two renames rather than a full extraction. A failure is
 * logged and the install falls back to the normal path.
 */
function stageInstaller(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    log.info("updater: staging", { file })
    const child = spawn(file, ["--stage"], { windowsHide: true, stdio: "ignore" })
    const timer = setTimeout(() => {
      log.error("updater: staging timed out", { file })
      child.kill()
      resolve(false)
    }, 120_000)

    child.once("error", (cause) => {
      clearTimeout(timer)
      log.error("updater: staging failed to start", { message: cause.message })
      resolve(false)
    })
    child.once("exit", (code) => {
      clearTimeout(timer)
      log.info("updater: staged", { file, code })
      resolve(code === 0)
    })
  })
}

export function cleanupOldInstall() {
  if (!app.isPackaged) return

  const install = path.dirname(app.getPath("exe"))
  const previous = `${install}.old`

  if (!existsSync(previous)) return

  // The installer renames the old install aside and returns before deleting it, so the update is a
  // swap and not a 700 MB delete. Deleting it once the new window is up keeps that wait off the
  // installer and still leaves no copy behind.
  const timer = setTimeout(() => {
    rm(previous, { recursive: true, force: true }).catch((cause) =>
      log.error("updater: previous install cleanup failed", {
        path: previous,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    )
  }, 5_000)

  timer.unref()
}

export function startUpdater() {
  if (started) return

  started = true

  if (!feedPresent()) {
    publish({ state: "unsupported" })
    return
  }

  // A check never downloads on its own: the user sees the version and asks for it. An install that was
  // downloaded and deferred lands on the next quit.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false

  autoUpdater.on("checking-for-update", () => publish({ state: "checking" }))
  autoUpdater.on("update-available", (info) => {
    if (!isNewer(info.version, app.getVersion())) {
      log.info("updater: release is not newer than the installed build", {
        release: info.version,
        installed: app.getVersion(),
      })
      publish({ state: "up-to-date", checkedAt: Date.now() })

      return
    }

    publish(available(info))
  })
  autoUpdater.on("update-not-available", () => publish({ state: "up-to-date", checkedAt: Date.now() }))
  autoUpdater.on("download-progress", (progress: ProgressInfo) => {
    const version = status.version

    publish(downloading(version, Math.max(0, Math.min(100, progress.percent))))
  })
  autoUpdater.on("update-downloaded", (info) => {
    if (!isNewer(info.version, app.getVersion())) {
      log.info("updater: discarding an installer that is not newer", {
        release: info.version,
        installed: app.getVersion(),
      })
      downloaded = undefined
      publish({ state: "up-to-date", checkedAt: Date.now() })

      return
    }

    downloaded = info.downloadedFile

    const next: UpdateStatus = { ...available(info), state: "ready" }

    log.info("updater: downloaded", { version: info.version, file: downloaded })
    staging = stageInstaller(info.downloadedFile)
    publish(next)
    // The hash is read from the bytes on disk, not from the feed: it is the installer the user
    // will run, and the window prints it so the file can be checked outside the app too.
    void sha256File(info.downloadedFile)
      .then((sha256) => {
        if (sha256) publish({ ...next, sha256 })
      })
      .catch(() => undefined)
  })
  autoUpdater.on("error", (cause) => {
    const text = cause instanceof Error ? cause.message : String(cause)

    // A missing feed is a packaging fact, not a failed update.
    if (text.includes("app-update.yml")) {
      publish({ state: "unsupported" })

      return
    }

    publish(failure("event", cause))
  })

  publish({ state: "idle" })

  setTimeout(() => void checkForUpdates(), FIRST_CHECK_MS)
  setInterval(() => void checkForUpdates(), POLL_MS).unref()
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!feedPresent()) {
    publish({ state: "unsupported" })

    return status
  }

  if (status.state === "downloading") return status

  publish({ state: "checking" })

  try {
    await autoUpdater.checkForUpdates()
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause)
    // The feed can disappear between the check above and electron-updater's own read of it: an
    // unpacked build is often replaced in place while it runs. That is a missing feed, not a
    // failed update, so it reports the same state an unpacked install starts in.
    if (text.includes("app-update.yml")) {
      publish({ state: "unsupported" })
    } else {
      publish(failure("check", cause))
    }
  }

  return status
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  if (!feedPresent()) {
    publish({ state: "unsupported" })

    return status
  }

  if (status.state === "downloading" || status.state === "ready") return status

  if (status.state !== "available") await checkForUpdates()

  if (status.state !== "available") return status

  if (!status.version || !isNewer(status.version, app.getVersion())) {
    publish({ state: "up-to-date", checkedAt: Date.now() })

    return status
  }

  log.info("updater: downloading", { version: status.version })
  publish(downloading(status.version, 0))

  try {
    await autoUpdater.downloadUpdate()
  } catch (cause) {
    publish(failure("download", cause))
  }

  return status
}

/** SHA-256 of a file on disk, or undefined when it is gone. */
export async function sha256File(file: string | undefined): Promise<string | undefined> {
  if (!file || !existsSync(file)) return undefined

  return new Promise((resolve) => {
    const hash = createHash("sha256")
    const stream = createReadStream(file)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("end", () => resolve(hash.digest("hex")))
    stream.on("error", () => resolve(undefined))
  })
}

/**
 * Starts the downloaded installer. NSIS runs it silently and relaunches the app; electron-updater never
 * resolves the call, so nothing here waits for one.
 */
export async function installUpdate(): Promise<UpdateStatus> {
  if (status.state !== "ready") return status

  // The updater reports a download as ready before it proves the file survived antivirus or a
  // cleanup pass. A missing installer used to quit the app and leave the user with a dead shortcut.
  if (!downloaded || !existsSync(downloaded)) {
    log.error("updater: installer missing", { file: downloaded })
    publish(failed("The downloaded installer is gone. Check for updates again."))

    return status
  }

  log.info("updater: installing", { version: status.version, file: downloaded })

  // A stage still unpacking when the user clicks install is awaited here; the rename that follows
  // is what makes the click fast. A failed or unsupported stage leaves the installer its normal path.
  if (staging) await staging

  try {
    // Silent install, then the installer relaunches the app on the new version. The window goes away
    // for the directory swap and comes back updated; no wizard, no manual restart.
    autoUpdater.quitAndInstall(true, true)
  } catch (cause) {
    publish(failure("install", cause))
  }

  return status
}
