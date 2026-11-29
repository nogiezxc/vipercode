import { Effect } from "effect"
import { SpeechRpcs } from "../../shared/ipc-rpc"
import { IpcPortHandoff } from "../ipc-transport"
import { startSpeech, stopSpeech } from "../speech"
import { sender } from "./context"

export const speechHandlers = SpeechRpcs.toLayer(
  Effect.gen(function* () {
    const handoff = yield* IpcPortHandoff

    return SpeechRpcs.of({
      SpeechStart: (_, context) => Effect.sync(() => startSpeech(sender(handoff, context))),
      SpeechStop: (_, context) => Effect.sync(() => stopSpeech(sender(handoff, context))),
    })
  }),
)