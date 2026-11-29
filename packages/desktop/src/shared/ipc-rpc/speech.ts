import { Rpc, RpcGroup } from "effect/rpc"

/** Opens the microphone on the local recogniser. Audio never leaves the machine. */
export const SpeechStart = Rpc.make("SpeechStart")

/** Closes the microphone and lets the last utterance finish. */
export const SpeechStop = Rpc.make("SpeechStop")

export const SpeechRpcs = RpcGroup.make(SpeechStart, SpeechStop)