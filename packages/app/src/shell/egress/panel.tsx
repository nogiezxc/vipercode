import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { Switch } from "@opencode/ui/switch"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import {
  infiniteDefaults,
  infiniteUiLanes,
  laneLabel,
  phaseLabel,
  type InfiniteLane,
  type InfiniteSettings,
  type ProviderVerdict,
} from "@/egress"
import "./egress.css"

type Notice = { tone: "ok" | "bad"; text: string }

/**
 * Everything the strip cannot fit: what the WARP exit is, what the last rotations did, and
 * the numbers that decide when the engine moves by itself.
 *
 * The form is a draft. Nothing reaches the engine until Save, so a half-typed timeout never
 * becomes a running configuration, and a save that is refused leaves the draft on screen.
 */
export function EgressPanel() {
  const platform = usePlatform()
  const engine = () => platform.egress
  const state = () => engine()?.state()
  const saved = () => engine()?.settings()

  const [draft, setDraft] = createSignal<InfiniteSettings>({ ...infiniteDefaults })
  const [dirty, setDirty] = createSignal(false)
  const [busy, setBusy] = createSignal<string | null>(null)
  const [notice, setNotice] = createSignal<Notice | null>(null)
  // Rotation rows and the session clock read as relative time. The tick is one second only
  // while a rotation is running, because that is the only moment a stale second is visible;
  // idle panels wake every five seconds instead of sixty times a minute.
  const [clock, setClock] = createSignal(Date.now())
  const [elapsed, setElapsed] = createSignal(0)
  const working = () => busy() !== null || state()?.phase === "rotating" || state()?.phase === "probing"
  let mark = 0

  createEffect(() => {
    if (!working()) {
      mark = 0
      setElapsed(0)
      return
    }
    if (!mark) mark = Date.now()
  })

  createEffect(() => {
    const fast = working()
    const timer = setInterval(() => {
      setClock(Date.now())
      if (mark) setElapsed(Date.now() - mark)
    }, fast ? 1_000 : 5_000)
    onCleanup(() => clearInterval(timer))
  })

  // A settings change from another window replaces the draft only when the reader has not
  // started editing: a save elsewhere must not overwrite a half-typed value here.
  createEffect(() => {
    const next = saved()
    if (next && !dirty()) setDraft(next)
  })

  const patch = (part: Partial<InfiniteSettings>) => {
    setDirty(true)
    setDraft((previous) => ({ ...previous, ...part }))
  }

  const run = async (key: string, work: () => Promise<Notice | null>) => {
    if (busy()) return
    setBusy(key)
    setNotice(null)
    try {
      setNotice(await work())
    } catch (error) {
      setNotice({ tone: "bad", text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(null)
    }
  }

  const rotate = (lane?: InfiniteLane) =>
    run(lane ?? "rotate", async () => {
      const result = await engine()!.rotate(lane)
      if (!result.ok) return { tone: "bad", text: result.error ?? "rotation failed" }
      const from = result.fromV6 || result.from || "new route"
      const to = result.toV6 || result.to || ""
      return { tone: "ok", text: `${laneLabel((result.lane ?? lane ?? "warp") as InfiniteLane)}: ${from} → ${to} in ${duration(result.ms ?? 0)}` }
    })

  const check = () =>
    run("check", async () => {
      await engine()!.check()
      return { tone: "ok", text: "Lane health refreshed" }
    })

  const save = () =>
    run("save", async () => {
      await engine()!.save(draft())
      setDirty(false)
      return { tone: "ok", text: "Settings applied" }
    })

  return (
    <Dialog size="x-large" containerClass="egress-dialog">
      <DialogHeader>
        <DialogTitleGroup
          title="Routes"
          description="The WARP exit this app uses, and how quickly it can change."
        />
      </DialogHeader>

      <DialogBody class="egress-panel">
        <Show when={notice()}>
          {(current) => (
            <div data-slot="egress-notice" data-tone={current().tone} role="status">
              <Show when={current().tone === "bad"} fallback={<Icon name="check" />}>
                <Icon name="info" />
              </Show>
              <span>{current().text}</span>
            </div>
          )}
        </Show>

        <section data-slot="egress-section" data-pane="now">
          <header data-slot="egress-section-head">
            <h3>Now</h3>
            <Show when={working() && elapsed() > 0}>
              <span data-slot="egress-elapsed">{duration(elapsed())}</span>
            </Show>
            <span data-slot="egress-phase-pill" data-phase={state()?.phase ?? "idle"}>
              {state() ? phaseLabel(state()!) : "connecting"}
            </span>
          </header>

          <Show
            when={state()}
            fallback={
              <p data-slot="egress-empty">
                Route engine not connected. The desktop service is still coming up; no stale values are shown.
              </p>
            }
          >
            {(current) => (
              <dl data-slot="egress-readout">
                <div>
                  <dt>Lane</dt>
                  <dd>{laneLabel(current().lane)}</dd>
                </div>
                <div>
                  <dt>IPv6</dt>
                  <dd data-slot="egress-mono">{current().trace?.ipv6 || "no route yet"}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{current().trace?.loc || "unknown"}</dd>
                </div>
                <div>
                  <dt>Colo</dt>
                  <dd>{current().trace?.colo || "unknown"}</dd>
                </div>
                <div data-slot="egress-endpoint">
                  <dt>Endpoint</dt>
                  <dd data-slot="egress-mono">{current().endpoint || "not registered"}</dd>
                </div>
                <div>
                  <dt>Uptime</dt>
                  <dd>{since(current().since, clock())}</dd>
                </div>
                <div>
                  <dt>Rotations</dt>
                  <dd>
                    {current().rotations}
                    <Show when={current().recoveries}>
                      {(count) => <span data-slot="egress-sub"> · {count()} auto</span>}
                    </Show>
                  </dd>
                </div>
                <div>
                  <dt>Failures</dt>
                  <dd data-tone={current().failures > 0 ? "bad" : undefined}>{current().failures}</dd>
                </div>
                <div data-slot="egress-wide">
                  <dt>Provider</dt>
                  <dd data-tone={providerTone(current().provider)}>{providerText(current().provider)}</dd>
                </div>
              </dl>
            )}
          </Show>

          <Show when={state()?.watch}>
            {(line) => (
              <p data-slot="egress-watch">
                <Icon name="status" />
                <span>{line()}</span>
              </p>
            )}
          </Show>
        </section>

        <section data-slot="egress-section" data-pane="warp">
          <header data-slot="egress-section-head">
            <h3>WARP</h3>
            <Button variant="ghost" size="small" icon="refresh" disabled={busy() === "check"} onClick={() => void check()}>
              {busy() === "check" ? "Checking" : "Check exit"}
            </Button>
          </header>

          <div data-slot="egress-cards">
            <For each={infiniteUiLanes}>
              {(lane) => {
                const entry = () => state()?.health.find((item: { lane: InfiniteLane }) => item.lane === lane)
                const active = () => state()?.lane === lane
                return (
                  <article data-slot="egress-card" data-active={active() ? "" : undefined}>
                    <header>
                      <span
                        data-slot="egress-dot"
                        data-state={!state() ? "unknown" : active() ? "current" : entry()?.alive ? "ok" : "down"}
                      />
                      <strong>{laneLabel(lane)}</strong>
                      <Show when={active()}>
                        <span data-slot="egress-live">live</span>
                      </Show>
                    </header>
                    <p>
                      <Show when={entry()?.checkedAt} fallback={state() ? "not probed" : "waiting for engine"}>
                        {entry()!.alive ? `${entry()!.latencyMs} ms` : "unreachable"} · {ago(entry()!.checkedAt, clock())}
                      </Show>
                    </p>
                    <div data-slot="egress-card-actions">
                      <Button
                        variant="ghost"
                        size="small"
                        icon="refresh"
                        data-rotating={busy() !== null ? "" : undefined}
                        disabled={busy() !== null}
                        onClick={() => void rotate(lane)}
                      >
                        Rotate
                      </Button>
                    </div>
                  </article>
                )
              }}
            </For>
          </div>
        </section>

        <section data-slot="egress-section" data-pane="history">
          <header data-slot="egress-section-head">
            <h3>History</h3>
            <span data-slot="egress-sub">{state()?.history.length ?? 0} recorded</span>
          </header>

          <Show
            when={state()?.history.length}
            fallback={<p data-slot="egress-empty">No rotations yet. Rotate now writes the first one.</p>}
          >
            <ul data-slot="egress-history">
              <For each={state()!.history.slice(0, 12)}>
                {(record) => (
                  <li data-ok={record.ok ? "" : undefined}>
                    <span data-slot="egress-history-lane">{laneLabel(record.lane)}</span>
                    <span
                      data-slot="egress-history-route"
                      title={`${record.from || "new"} → ${record.to || "none"}`}
                    >
                      {record.from || "new"} → {record.to || "none"}
                    </span>
                    <span data-slot="egress-history-meta">
                      {duration(record.ms)} · {ago(record.at, clock())}
                    </span>
                    <Show when={!record.ok}>
                      <span data-slot="egress-history-error">{record.error}</span>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>

        <section data-slot="egress-section" data-pane="behaviour">
          <header data-slot="egress-section-head">
            <h3>Behaviour</h3>
            <Show when={dirty()}>
              <span data-slot="egress-dirty">unsaved</span>
            </Show>
          </header>

          <div data-slot="egress-form">
            <Switch
              checked={draft().autoRecover}
              onChange={(checked) => patch({ autoRecover: checked })}
              description="When the sidecar reports a limit, rotate instead of stopping."
            >
              Recover automatically
            </Switch>

            <Switch
              checked={draft().watchLimits}
              onChange={(checked) => patch({ watchLimits: checked })}
              description="Read the sidecar's own log for 429s, quota and reset wording."
            >
              Watch the log
            </Switch>

            <Switch
              checked={draft().resume}
              onChange={(checked) => patch({ resume: checked })}
              description="Restart the sidecar after a rotation so the session continues on the new route."
            >
              Resume the session
            </Switch>

            <Switch
              checked={draft().verifyProvider}
              onChange={(checked) => patch({ verifyProvider: checked })}
              description="Probe the provider before and after a rotation. An account limit pauses the hunt and keeps the working exit instead of spending registrations."
            >
              Verify the new exit
            </Switch>

            <label data-slot="egress-field">
              <span>Cooldown</span>
              <input
                type="number"
                min="0"
                max="600"
                step="1"
                value={Math.round(draft().cooldownMs / 1000)}
                onInput={(event) => patch({ cooldownMs: Number(event.currentTarget.value) * 1000 })}
              />
              <em>seconds between rotations</em>
            </label>

            <label data-slot="egress-field">
              <span>Attempts</span>
              <input
                type="number"
                min="0"
                max="9999"
                step="1"
                value={draft().tries}
                onInput={(event) => patch({ tries: Number(event.currentTarget.value) })}
              />
              <em>addresses per rotation; 0 keeps rotating until a valid exit</em>
            </label>

            <label data-slot="egress-field">
              <span>Probe timeout</span>
              <input
                type="number"
                min="1"
                max="60"
                step="1"
                value={Math.round(draft().probeTimeoutMs / 1000)}
                onInput={(event) => patch({ probeTimeoutMs: Number(event.currentTarget.value) * 1000 })}
              />
              <em>seconds before a lane is called dead</em>
            </label>

            <label data-slot="egress-field" data-wide="">
              <span>Provider endpoint</span>
              <input
                type="text"
                spellcheck={false}
                placeholder="https://opencode.ai/inference/openai/v1/chat/completions"
                value={draft().providerEndpoint}
                onInput={(event) => patch({ providerEndpoint: event.currentTarget.value })}
              />
              <em>one token per rotation — DeepSeek is the free lane that runs out first</em>
            </label>

            <label data-slot="egress-field" data-wide="">
              <span>Provider model</span>
              <input
                type="text"
                spellcheck={false}
                placeholder="deepseek-v4.1-flash-free"
                value={draft().providerModel}
                onInput={(event) => patch({ providerModel: event.currentTarget.value })}
              />
              <em>the model the verification spends one token on — DeepSeek free is keyless</em>
            </label>

            <label data-slot="egress-field" data-wide="">
              <span>Provider key</span>
              <input
                type="password"
                spellcheck={false}
                placeholder="leave empty for no key"
                value={draft().providerKey}
                onInput={(event) => patch({ providerKey: event.currentTarget.value })}
              />
              <em>sent as the bearer token by the verification only</em>
            </label>
          </div>
        </section>

      </DialogBody>

      <DialogFooter>
        <Show when={dirty()}>
          <span data-slot="egress-sub">Changes apply on save</span>
        </Show>
        <Button variant="ghost" onClick={() => setDraft({ ...infiniteDefaults })} disabled={busy() !== null}>
          Reset defaults
        </Button>
        <Button variant="neutral" disabled={!dirty() || busy() !== null} onClick={() => void save()}>
          {busy() === "save" ? "Saving" : "Save"}
        </Button>
        <Button variant="contrast" disabled={busy() !== null} onClick={() => void rotate()}>
          <Show when={busy() === "rotate"} fallback={<Icon name="refresh" />}>
            <Loader width={14} height={14} />
          </Show>
          Rotate now
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/** A verdict is a status, so it reads in one word and explains itself in the title. */
function providerText(verdict: ProviderVerdict | null | undefined) {
  if (!verdict) return "not checked"
  if (verdict.status === "ok") return `accepted · ${verdict.model}`
  if (verdict.status === "limited") {
    // An account-scope refusal survives any address, so the report says which one it is
    // instead of implying that another rotation would clear it.
    if (verdict.scope === "identity") {
      if (verdict.retryAfterMs > 0) return `account allowance spent · resets in ${wait(verdict.retryAfterMs)}`
      return "account allowance spent · exit held"
    }
    if (verdict.retryAfterMs > 0) return `exit allowance spent · resets in ${wait(verdict.retryAfterMs)}`
    return `exit limited · ${verdict.ip}`
  }
  return `unverified · ${verdict.detail || "no answer"}`
}

function providerTone(verdict: ProviderVerdict | null | undefined) {
  if (!verdict) return undefined
  if (verdict.status === "ok") return "ok"
  if (verdict.status === "limited") return "bad"
  return undefined
}

/** Seconds, minutes, or an hour and change: the width a status row can afford. */
function duration(ms: number) {
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`
  return `${Math.round(ms / 60_000)} min`
}

function ago(at: number, now: number) {
  const seconds = Math.max(0, Math.round((now - at) / 1_000))
  if (seconds < 5) return "just now"
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3_600) return `${Math.round(seconds / 60)}m ago`
  return `${Math.round(seconds / 3_600)}h ago`
}

function since(at: number, now: number) {
  const seconds = Math.max(0, Math.round((now - at) / 1_000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3_600)}h ${Math.floor((seconds % 3_600) / 60)}m`
}

/** A wait in the units a person reads. */
function wait(ms: number) {
  const total = Math.max(0, Math.round(ms / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return `${minutes}m`
  return `${total}s`
}