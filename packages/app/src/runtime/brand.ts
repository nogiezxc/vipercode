/**
 * Every external destination the client itself links to.
 *
 * Nothing here belongs to a provider. The app is a generic client: providers are chosen by the
 * user, and their endpoints live in the community add-on registry, never in this file.
 */
export const BRAND = {
  name: "Vipercode",
  repo: "https://github.com/rajwardhanspimple/ViperCode",
  issues: "https://github.com/rajwardhanspimple/ViperCode/issues",
  discussions: "https://github.com/rajwardhanspimple/ViperCode/discussions",
  releases: "https://github.com/rajwardhanspimple/ViperCode/releases/latest",
  docs: "https://github.com/rajwardhanspimple/ViperCode/blob/main/README.md",
  addons: "https://github.com/rajwardhanspimple/ViperCode/blob/main/PRESETS.md",
  security: "https://github.com/rajwardhanspimple/ViperCode/blob/main/docs/security/virustotal.md",
  bugReport: "https://github.com/rajwardhanspimple/ViperCode/issues/new?template=bug-report.yml",
  featureRequest: "https://github.com/rajwardhanspimple/ViperCode/issues/new?template=feature-request.yml",
} as const
