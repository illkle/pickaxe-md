import { readdir, rm } from "node:fs/promises"

// tsc leaves outputs of deleted or renamed modules behind. Keep current
// entries available to readers throughout a rebuild, including local demos.
const output = new URL("../dist/", import.meta.url)
const sources = new Set(await readdir(new URL("../src/", import.meta.url)))
for (const name of await readdir(output)) {
  const source = name.replace(/\.(?:d\.ts|js)$/, ".ts")
  if (source !== name && !sources.has(source)) await rm(new URL(name, output), { force: true })
}
