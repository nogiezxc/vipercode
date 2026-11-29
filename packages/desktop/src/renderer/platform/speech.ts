import type { SpeechPlatform } from "@opencode/app/desktop"
import type { ElectronAPI } from "../api-types"

export function createSpeechPlatform(api: ElectronAPI): SpeechPlatform {
  return {
    start: () => api.speechStart(),
    stop: () => api.speechStop(),
    onChange: (listener) => api.onSpeechChanged(listener),
  }
}