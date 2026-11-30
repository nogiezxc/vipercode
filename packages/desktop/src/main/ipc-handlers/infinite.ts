import { Effect } from "effect"
import { InfiniteRpcs } from "../../shared/ipc-rpc"
import { InfiniteChanged } from "../../shared/ipc-rpc/events"
import { emitIpcEvent } from "../ipc-events"
import { engine } from "../infinite/engine"
import { BackgroundService } from "../service/background-service"
import { SidecarCredentials } from "../service/sidecar-credentials"
import { getMainWindows } from "../windows"

/**
 * The egress engine's IPC face.
 *
 * Side effects that belong to the main process — restarting the sidecar, pushing a state
 * change to every open window — are wired here rather than inside the engine, so the
 * engine stays testable and has no dependency on Electron's window tree.
 */
export const infiniteHandlers = InfiniteRpcs.toLayer(
  Effect.gen(function* () {
    const background = yield* BackgroundService.Service

    engine.configure({
      restartSidecar: async () => {
        // A reconnect restarts the CLI service and hands every window the new origin.
        await Effect.runPromise(background.reconnect).then(SidecarCredentials.ready)
      },
    })

    // One subscription for the process: the engine emits a whole snapshot each time and
    // every window draws it, so a window opened mid-rotation is never out of date. The burst
    // from a hunt (phase, provider, watch, health) is coalesced to the last snapshot at a
    // paint-friendly cadence: the renderer only needs the final state, and 20 whole-state
    // renders per rotation were what made the pulse and the session list stutter.
    let queued: unknown
    let timer: ReturnType<typeof setTimeout> | undefined
    const send = (state: unknown) => {
      for (const win of getMainWindows()) {
        if (win.isDestroyed() || win.webContents.isDestroyed()) continue
        emitIpcEvent(win.webContents, new InfiniteChanged({ state: state as never }))
      }
    }
    const flush = () => {
      timer = undefined
      const state = queued
      queued = undefined
      if (state !== undefined) send(state)
    }
    const publish = (state: unknown) => {
      queued = state
      if (timer) return
      timer = setTimeout(flush, 50)
      timer.unref?.()
    }
    engine.on("state", publish)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        engine.off("state", publish)
        if (timer) clearTimeout(timer)
        timer = undefined
        if (queued !== undefined) {
          send(queued)
          queued = undefined
        }
      }),
    )

    return InfiniteRpcs.of({
      InfiniteGetState: () => Effect.sync(() => engine.snapshot()),
      InfiniteGetSettings: () => Effect.sync(() => engine.settings),
      InfiniteSetSettings: ({ settings }) => Effect.sync(() => engine.setSettings(settings)),
      InfiniteSetLane: ({ lane }) =>
        Effect.tryPromise(() => engine.activate(lane)).pipe(
          Effect.catch(() => Effect.sync(() => engine.snapshot())),
        ),
      InfiniteRotate: ({ lane, recovery, sessionID }) =>
        Effect.tryPromise(() => engine.rotate(lane, recovery, sessionID)).pipe(
          Effect.map((result) => ({ ...result })),
          Effect.catch((error: unknown) =>
            Effect.sync(() => ({
              ok: false,
              from: "",
              to: "",
              fromV4: "",
              toV4: "",
              fromV6: "",
              toV6: "",
              lane: "warp" as const,
              ms: 0,
              error: error instanceof Error ? error.message : String(error),
            })),
          ),
        ),
      InfiniteArm: ({ armed }) =>
        Effect.sync(() => {
          engine.setArmed(armed)
          return engine.snapshot()
        }),
      InfiniteCheckLanes: () =>
        Effect.tryPromise(() => engine.checkLanes()).pipe(
          Effect.catch(() => Effect.sync(() => engine.snapshot())),
        ),
      InfiniteObserve: ({ line }) => Effect.sync(() => engine.observe(line)),
      // Vipercode ships pinned engines only: the update RPCs answer "nothing to do" and the
      // engine's GitHub-based check/replace path is gone.
      InfiniteCheckUpdate: () => Effect.sync(() => ({ available: false, version: "" })),
      InfiniteApplyUpdate: () => Effect.sync(() => ({ ok: false, error: "updates are disabled in this build" })),
    })
  }),
)