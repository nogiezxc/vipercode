import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform, type UpdateStatus } from "@/runtime/platform/platform"
import "./updates.css"

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
// One system notification per release per app run, however many times the state is re-read.
const announced = new Set<string>()

const label = (status: UpdateStatus | undefined) => {
  if (!status) return "updates"
  switch (status.state) {
    case "checking":
      return "checking"
    case "available":
      return status.version ?? "update"
    case "downloading":
      return status.percent === undefined ? "downloading" : `${Math.round(status.percent)}%`
    case "ready":
      return "restart"
    case "up-to-date":
      return "up to date"
    case "error":
      return "retry"
    case "idle":
      return "check"
    case "unsupported":
      return "updates"
  }
}

/**
 * The updater control in the caption row, next to the window buttons.
 *
 * One control, one meaning per state: a quiet version label when there is nothing to do, a
 * download when a release is waiting, a progress readout while it lands, a restart when it is
 * ready. It never opens a window of its own on the first paint and never interrupts work; the
 * detail lives behind a click.
 */
export function UpdateButton() {
  const platform = usePlatform()
  const dialog = useDialog()
  const updates = () => platform.updates
  const [status, setStatus] = createSignal<UpdateStatus | undefined>(undefined)

  createEffect(() => {
    const api = updates()
    if (!api) return

    let alive = true
    const stop = api.onChange((next) => {
      if (alive) setStatus(next)
    })

    void api.state().then((next) => {
      if (!alive) return
      setStatus(next)
      // One check per launch, and only when the feed exists: an unsupported build stays quiet.
      if (next.state === "idle") void api.check().then((checked) => alive && setStatus(checked))
    })

    const timer = setInterval(() => {
      if (!alive) return
      const current = status()
      if (current && (current.state === "idle" || current.state === "up-to-date")) {
        void api.check().then((checked) => alive && setStatus(checked))
      }
    }, CHECK_INTERVAL_MS)

    onCleanup(() => {
      alive = false
      clearInterval(timer)
      stop()
    })
  })

  // The caption row is not a status bar: it stays empty unless the user has something to do.
  // A check in flight, a build that is already current, and an unsupported feed all pass silently.
  const visible = createMemo(() => {
    const current = status()
    return current?.state === "available" || current?.state === "downloading" || current?.state === "ready"
  })

  const open = () => {
    const api = updates()
    if (!api) return

    // One click on a waiting release starts the download and, once it is ready, the install. The
    // sheet is opened first so the progress and any failure stay visible until the window quits.
    if (status()?.state === "available") {
      void api
        .download()
        .then((next) => {
          setStatus(next)
          if (next.state === "ready") return api.install()
        })
        .catch(() => undefined)
    }

    void dialog.show(() => <UpdatePanel status={status()} onChange={setStatus} />)
  }

  createEffect(() => {
    const current = status()
    if (current?.state !== "available" || !current.version) return
    if (announced.has(current.version)) return
    announced.add(current.version)
    void platform
      .notify(
        `Vipercode ${current.version} is available`,
        "Open Vipercode to download and install the update.",
        () => open(),
      )
      .catch(() => undefined)
  })

  const tone = createMemo(() => {
    const current = status()
    if (!current) return "quiet"
    if (current.state === "available" || current.state === "ready") return "active"
    if (current.state === "error") return "error"
    return "quiet"
  })

  return (
    <Show when={visible()}>
      <button
        type="button"
        data-slot="update-button"
        data-tone={tone()}
        data-state={status()?.state ?? "idle"}
        title={status()?.state === "ready" ? "Update downloaded, restart to install" : "Vipercode updates"}
        aria-label={status()?.state === "ready" ? "Restart to install update" : "Vipercode updates"}
        onClick={open}
      >
        <Show
          when={status()?.state === "checking" || status()?.state === "downloading"}
          fallback={<Icon name={status()?.state === "ready" ? "download" : "refresh"} />}
        >
          <Loader />
        </Show>
        <span>{label(status())}</span>
        <Show when={status()?.state === "available" || status()?.state === "ready"}>
          <span data-slot="update-dot" aria-hidden="true" />
        </Show>
      </button>
    </Show>
  )
}

/**
 * The updater's detail sheet: what the release is, what it changes, the hash of the bytes,
 * and the one action that matches the current state.
 */
export function UpdatePanel(props: { status: UpdateStatus | undefined; onChange: (status: UpdateStatus) => void }) {
  const platform = usePlatform()
  const dialog = useDialog()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>(undefined)
  const [copied, setCopied] = createSignal(false)
  const [saved, setSaved] = createSignal<string | undefined>(undefined)

  const api = () => platform.updates
  // The sheet owns its state: progress and the hash arrive as events, and a prop captured at
  // open time would show the first snapshot forever.
  const [status, setStatus] = createSignal<UpdateStatus | undefined>(props.status)

  createEffect(() => {
    const current = api()
    if (!current) return

    const stop = current.onChange((next) => setStatus(next))
    void current.state().then((next) => setStatus(next))
    onCleanup(stop)
  })

  const run = async (work: () => Promise<UpdateStatus>, close = false) => {
    if (busy() || !api()) return
    setBusy(true)
    setError(undefined)
    try {
      const next = await work()
      setStatus(next)
      if (close) dialog.close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const action = () => {
    const current = status()
    if (!current) return
    switch (current.state) {
      case "available":
        // The sheet stays up through the download, then hands straight to the installer. The window
        // only closes when the installer takes over, so a refusal is still visible here.
        return void run(async () => {
          const next = await api()!.download()
          if (next.state === "ready") await api()!.install()
          return next
        })
      case "ready":
        // The window quits on a successful install, so closing the sheet first only hides the
        // error when the installer refuses to start.
        return void run(async () => {
          await api()!.install()
          return current
        })
      case "downloading":
        return undefined
      default:
        return void run(() => api()!.check())
    }
  }

  const details = () => {
    const current = status()
    return [
      "Vipercode update failed",
      `installed: ${platform.version ?? "unknown"}`,
      `target: ${current?.version ?? "unknown"}`,
      `state: ${current?.state ?? "unknown"}`,
      `error: ${error() ?? current?.error ?? "unknown"}`,
    ].join("\n")
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details())
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard access can be denied; Export diagnostics still carries the same log.
    }
  }

  const diagnostics = async () => {
    try {
      const path = await platform.exportDebugLogs?.()
      if (path) setSaved(path)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const actionLabel = () => {
    switch (status()?.state) {
      case "available":
        return "Update now"
      case "ready":
        return "Restart and install"
      case "downloading":
        return status()?.percent === undefined ? "Downloading" : `Downloading ${Math.round(status()!.percent!)}%`
      case "checking":
        return "Checking"
      case "error":
        return "Try again"
      case "up-to-date":
        return "Check again"
      case "unsupported":
        return "Unavailable"
      default:
        return "Check for updates"
    }
  }

  return (
    <Dialog size="large" fit>
      <DialogHeader>
        <DialogTitleGroup title="Updates" description="Vipercode installs a new build over the old one and reopens it." />
      </DialogHeader>

      <DialogBody class="update-panel">
        <section data-slot="update-card">
          <header data-slot="update-card-head">
            <span data-slot="update-state" data-state={status()?.state ?? "idle"}>
              {label(status())}
            </span>
            <Show when={status()?.version}>
              {(version) => <span data-slot="update-version">v{version()}</span>}
            </Show>
            <Show when={platform.version}>
              {(current) => <span data-slot="update-current">installed {current()}</span>}
            </Show>
          </header>

          <Show
            when={status()?.notes}
            fallback={<p data-slot="update-notes">No release notes on this build.</p>}
          >
            {(notes) => <p data-slot="update-notes">{notes()}</p>}
          </Show>

          <Show when={status()?.sha256}>
            {(hash) => (
              <div data-slot="update-hash">
                <span>SHA-256</span>
                <code>{hash()}</code>
              </div>
            )}
          </Show>

          <Show when={status()?.state === "downloading"}>
            <div data-slot="update-progress" role="progressbar" aria-valuenow={status()?.percent ?? 0}>
              <span style={{ width: `${Math.round(status()?.percent ?? 0)}%` }} />
            </div>
          </Show>

          <Show when={error() ?? status()?.error}>
            {(message) => (
              <>
                <p data-slot="update-error">{message()}</p>
                <div data-slot="update-actions">
                  <Button variant="ghost" onClick={copy}>
                    {copied() ? "Copied" : "Copy details"}
                  </Button>
                  <Show when={platform.exportDebugLogs}>
                    <Button variant="ghost" onClick={diagnostics}>
                      Export diagnostics
                    </Button>
                  </Show>
                </div>
              </>
            )}
          </Show>

          <Show when={saved()}>
            {(path) => (
              <p data-slot="update-saved">
                Saved to <code>{path()}</code>
              </p>
            )}
          </Show>
        </section>
      </DialogBody>

      <DialogFooter>
        <Button variant="ghost" onClick={() => dialog.close()}>
          Close
        </Button>
        <Button variant="contrast" disabled={busy() || status()?.state === "unsupported"} onClick={action}>
          {actionLabel()}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
