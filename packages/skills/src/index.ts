export * as Skills from "./index.js"

export type { Catalog, Detection, DetectInput, Entry, Fingerprint } from "./schema.js"
export { DetectInput } from "./schema.js"
export { departments, generatedFrom, get, has, resolve, skills } from "./catalog.js"
export { detect, search, tokenize } from "./detect.js"
export { DepartmentHints, TokenHints } from "./hints.js"
export { empty, scan } from "./fingerprint.js"
