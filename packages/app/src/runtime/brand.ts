/**
 * Every external destination the client itself links to.
 *
 * Nothing here belongs to a provider. The app is a generic client: providers are chosen by the
 * user, and their endpoints live in the community add-on registry, never in this file.
 */
export const BRAND = {
  name: "Vipercode",
  // One owner, one repo: the public tree the release feed and the in-app Help menu both read.
  repo: "https://github.com/nogiezxc/ViperCode",
  issues: "https://github.com/nogiezxc/ViperCode/issues",
  discussions: "https://github.com/nogiezxc/ViperCode/discussions",
  releases: "https://github.com/nogiezxc/ViperCode/releases/latest",
  docs: "https://github.com/nogiezxc/ViperCode#readme",
  addons: "https://github.com/nogiezxc/ViperCode/blob/main/PRESETS.md",
  security: "https://github.com/nogiezxc/ViperCode/blob/main/docs/security/virustotal.md",
  // Bugs go straight to the operator's Telegram; GitHub issues stay for code reports.
  bugReport: "https://t.me/wlmnogie",
  featureRequest: "https://github.com/nogiezxc/ViperCode/issues/new",
} as const
