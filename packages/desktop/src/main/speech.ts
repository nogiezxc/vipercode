import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { app, type WebContents } from "electron"
import log from "electron-log/main.js"
import { SpeechChanged } from "../shared/ipc-rpc/events"
import { emitIpcEvent } from "./ipc-events"

// Windows ships the same recogniser the dictation key uses, offline and already on disk. The helper
// keeps one engine and one grammar alive; a press only opens the microphone and starts a recognition
// pass, which is a few milliseconds once the engine exists.
const SCRIPT = "speech.ps1"
const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")

let child: ChildProcess | undefined
let ready = false
let pendingStart = false
let active: WebContents | undefined
let commandFile: string | undefined
let idle: ReturnType<typeof setTimeout> | undefined

// The helper holds the recogniser, its grammar, and a PowerShell runtime: 80 MB idle, which is
// most of a window's worth for a feature used in bursts. It starts on the first press and shuts
// itself down after a minute of silence, so a session that never dictates pays nothing for it.
const IDLE_MS = 60_000

function disarmIdle() {
  if (idle) clearTimeout(idle)
  idle = undefined
}

function armIdle() {
  disarmIdle()
  idle = setTimeout(() => {
    idle = undefined
    shutdown()
  }, IDLE_MS)
  idle.unref?.()
}

/** Ask the helper to exit. Kept separate so idle quit and app quit share one path. */
function shutdown() {
  if (!child) return
  command("quit")
  const running = child
  child = undefined
  ready = false
  pendingStart = false
  setTimeout(() => running.kill(), 1_000).unref()
}

function scriptPath() {
  const root = app.isPackaged ? process.resourcesPath : app.getAppPath()
  return path.join(root, "speech", SCRIPT)
}

function publish(payload: { text?: string; final?: boolean; listening?: boolean; error?: string }) {
  if (!active || active.isDestroyed()) return
  emitIpcEvent(active, new SpeechChanged(payload))
}

function command(value: "start" | "stop" | "quit") {
  if (!commandFile) return
  const next = `${commandFile}.next`
  try {
    writeFileSync(next, value)
    renameSync(next, commandFile)
  } catch (cause) {
    log.error("speech: command failed", { value, message: cause instanceof Error ? cause.message : String(cause) })
  }
}

function handle(line: string) {
  let message: { type?: string; text?: string; final?: boolean; listening?: boolean; error?: string }
  try {
    message = JSON.parse(line)
  } catch {
    return
  }

  if (message.type === "ready") {
    ready = true
    if (pendingStart) {
      pendingStart = false
      command("start")
    }
    return
  }

  if (message.type === "hypothesis") {
    if (message.text) publish({ text: message.text })
    return
  }

  if (message.type === "result") {
    if (message.text) publish({ text: message.text, final: true })
    return
  }

  if (message.type === "state") {
    publish({ listening: message.listening === true })
    return
  }

  if (message.type === "error") {
    const text = message.error || ""
    log.error("speech: recognizer error", { error: text })
    // .NET raises a data-key exception when the machine has no default capture device. That is a
    // missing microphone, not a broken helper, so it gets the sentence a user can act on.
    const missing = /SetInputToDefaultAudioDevice|data item|no audio|0x80070490/i.test(text)
    publish({ error: missing ? "No microphone found. Connect one and try dictating again." : text || "The microphone could not start." })
  }
}

/** Starts the helper now so the first press does not wait for PowerShell and the speech engine. */
export function prepareSpeech() {
  if (process.platform !== "win32" || child) return

  const script = scriptPath()
  if (!existsSync(script)) {
    log.error("speech: helper missing", { script })
    return
  }

  commandFile = path.join(app.getPath("temp"), `vipercode-speech-${process.pid}.command`)
  try {
    unlinkSync(commandFile)
  } catch {}

  const spawned = spawn(
    POWERSHELL,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-CommandFile", commandFile],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  )

  child = spawned
  ready = false
  spawned.stdout?.setEncoding("utf8")

  let buffer = ""
  spawned.stdout?.on("data", (chunk: string) => {
    buffer += chunk
    let end = buffer.indexOf("\n")
    while (end >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line) handle(line)
      end = buffer.indexOf("\n")
    }
  })

  spawned.stderr?.on("data", (chunk: Buffer) => log.error("speech: helper stderr", { line: chunk.toString().trim() }))
  spawned.once("error", (cause) => {
    log.error("speech: helper failed to start", { message: cause.message })
    child = undefined
    ready = false
    publish({ error: "The local speech engine could not start." })
  })
  spawned.once("exit", (code) => {
    if (child !== spawned) return
    child = undefined
    ready = false
    log.info("speech: helper exited", { code })
    if (active && !active.isDestroyed()) publish({ listening: false, error: "The local speech engine stopped." })
  })
}

export function startSpeech(contents: WebContents) {
  if (process.platform !== "win32") {
    active = contents
    publish({ error: "Dictation is available on Windows only." })
    return
  }

  active = contents
  disarmIdle()
  if (!child) prepareSpeech()

  if (ready) command("start")
  else pendingStart = true
}

export function stopSpeech(contents: WebContents) {
  if (active !== contents) return
  pendingStart = false
  if (ready) command("stop")
  armIdle()
}

app.once("will-quit", shutdown)