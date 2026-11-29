import type { UpdatesPlatform, UpdateStatus } from "@opencode/app/desktop"
import type { ElectronAPI } from "../api-types"

/**
 * The window's view of electron-updater.
 *
 * Main owns the download and the install; the window only asks and listens. Every call
 * returns the whole status, so a window that was closed while a download ran still draws
 * the truth the first time it renders.
 */
export function createUpdatesPlatform(api: ElectronAPI): UpdatesPlatform {
  return {
    state: () => api.updateState(),
    check: () => api.updateCheck(),
    download: () => api.updateDownload(),
    install: () => api.updateInstall(),
    onChange(listener) {
      return api.onUpdateChanged((status: UpdateStatus) => listener(status))
    },
  }
}
