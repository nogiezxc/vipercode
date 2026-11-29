import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

const Lane = Schema.Literals(["warp"])

const Trace = Schema.Struct({
  ip: Schema.String,
  ipv4: Schema.String,
  ipv6: Schema.String,
  loc: Schema.String,
  colo: Schema.String,
  warp: Schema.String,
  at: Schema.Number,
})

const Rotation = Schema.Struct({
  at: Schema.Number,
  lane: Lane,
  from: Schema.String,
  to: Schema.String,
  fromV4: Schema.String,
  toV4: Schema.String,
  fromV6: Schema.String,
  toV6: Schema.String,
  ms: Schema.Number,
  ok: Schema.Boolean,
  verified: Schema.Boolean,
  error: Schema.String,
})

const Provider = Schema.Struct({
  status: Schema.Literals(["ok", "limited", "unknown"]),
  scope: Schema.Literals(["exit", "identity"]),
  ip: Schema.String,
  model: Schema.String,
  code: Schema.Number,
  at: Schema.Number,
  detail: Schema.String,
  retryAfterMs: Schema.Number,
})

const Health = Schema.Struct({
  lane: Lane,
  alive: Schema.Boolean,
  latencyMs: Schema.Number,
  checkedAt: Schema.Number,
  failures: Schema.Number,
})

const Recovery = Schema.Struct({
  at: Schema.Number,
  reason: Schema.String,
})

export const InfiniteState = Schema.Struct({
  lane: Lane,
  phase: Schema.Literals(["idle", "probing", "rotating", "ready", "armed", "error"]),
  next: Schema.NullOr(Lane),
  trace: Schema.NullOr(Trace),
  endpoint: Schema.String,
  armed: Schema.Boolean,
  autoRecover: Schema.Boolean,
  rotations: Schema.Number,
  recoveries: Schema.Number,
  failures: Schema.Number,
  since: Schema.Number,
  lastError: Schema.String,
  history: Schema.Array(Rotation),
  health: Schema.Array(Health),
  refusedExits: Schema.Number,
  watch: Schema.String,
  lastRecovery: Schema.NullOr(Recovery),
  holdUntil: Schema.Number,
  provider: Schema.NullOr(Provider),
  updateAvailable: Schema.Boolean,
  updateVersion: Schema.String,
})

export const InfiniteSettings = Schema.Struct({
  autoRecover: Schema.Boolean,
  /** The opt-in instruction sheet appended to every session system prompt. */
  autoJailbreak: Schema.Boolean,
  cooldownMs: Schema.Number,
  tries: Schema.Number,
  rotateTimeoutMs: Schema.Number,
  probeTimeoutMs: Schema.Number,
  resume: Schema.Boolean,
  watchLimits: Schema.Boolean,
  verifyProvider: Schema.Boolean,
  providerEndpoint: Schema.String,
  providerModel: Schema.String,
  providerKey: Schema.String,
})

export const InfiniteRotateResult = Schema.Struct({
  ok: Schema.Boolean,
  from: Schema.String,
  to: Schema.String,
  fromV4: Schema.String,
  toV4: Schema.String,
  fromV6: Schema.String,
  toV6: Schema.String,
  lane: Lane,
  ms: Schema.Number,
  error: Schema.String,
})

export const InfiniteGetState = Rpc.make("InfiniteGetState", { success: InfiniteState })

export const InfiniteGetSettings = Rpc.make("InfiniteGetSettings", { success: InfiniteSettings })

export const InfiniteSetSettings = Rpc.make("InfiniteSetSettings", {
  payload: { settings: InfiniteSettings },
  success: InfiniteSettings,
})

export const InfiniteSetLane = Rpc.make("InfiniteSetLane", {
  payload: { lane: Lane },
  success: InfiniteState,
})

export const InfiniteRotate = Rpc.make("InfiniteRotate", {
  // sessionID lets the engine keep that session's own exit history, so a limit rotation never
  // hands it back an address it already answered through.
  payload: {
    lane: Schema.optionalKey(Lane),
    recovery: Schema.optionalKey(Schema.Boolean),
    sessionID: Schema.optionalKey(Schema.String),
  },
  success: InfiniteRotateResult,
})

export const InfiniteArm = Rpc.make("InfiniteArm", {
  payload: { armed: Schema.Boolean },
  success: InfiniteState,
})

export const InfiniteCheckLanes = Rpc.make("InfiniteCheckLanes", { success: InfiniteState })

export const InfiniteObserve = Rpc.make("InfiniteObserve", {
  payload: { line: Schema.String },
})

export const InfiniteCheckUpdate = Rpc.make("InfiniteCheckUpdate", {
  success: Schema.Struct({
    available: Schema.Boolean,
    version: Schema.String,
  }),
})

export const InfiniteApplyUpdate = Rpc.make("InfiniteApplyUpdate", {
  success: Schema.Struct({
    ok: Schema.Boolean,
    error: Schema.optionalKey(Schema.String),
  }),
})

export const InfiniteRpcs = RpcGroup.make(
  InfiniteGetState,
  InfiniteGetSettings,
  InfiniteSetSettings,
  InfiniteSetLane,
  InfiniteRotate,
  InfiniteArm,
  InfiniteCheckLanes,
  InfiniteObserve,
  InfiniteCheckUpdate,
  InfiniteApplyUpdate,
)
