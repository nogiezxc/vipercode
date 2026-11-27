import { app } from "electron"

type Channel = "local" | "dev" | "beta" | "prod"

const raw = import.meta.env.OPENCODE_CHANNEL

export const CHANNEL: Channel = raw === "local" || raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

export const VERSION = app.isPackaged ? app.getVersion() : (process.env.OPENCODE_VERSION ?? app.getVersion())

const appNames: Record<string, string> = {
  dev: "Vipercode Dev",
  beta: "Vipercode Beta",
  prod: "Vipercode",
}

const appIDs: Record<string, string> = {
  dev: "ai.vipercode.desktop.dev",
  beta: "ai.vipercode.desktop.beta",
  prod: "ai.vipercode.desktop",
}

// Local renderer/server mode keeps the dev application identity.
export const APP_NAME = app.isPackaged ? appNames[CHANNEL] : "Vipercode Dev"

// An unpackaged build derives its profile from this id. Setting VIPERCODE_APP_ID keeps two
// checkouts (or a private and a public tree) from sharing one userData directory, one cache,
// and one single-instance lock.
const DEVELOPMENT_APP_ID = process.env.VIPERCODE_APP_ID?.trim() || "ai.vipercode.desktop.dev"

export const APP_ID = app.isPackaged ? appIDs[CHANNEL] : DEVELOPMENT_APP_ID
