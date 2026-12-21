import assert from "node:assert/strict"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"

// Each public entry is measured as a standalone ESM import, without peer dependencies.
const limits = { "": 3200, "/core": 44500, "/syntax": 7200, "/editor": 13800, "/tables": 53000 }
for (const [path, limit] of Object.entries(limits)) {
  const name = "pickaxe-md" + path
  const result = await build({
    stdin: { contents: 'export * from "' + name + '"', resolveDir: process.cwd() },
    bundle: true, minify: true, format: "esm", write: false,
    external: ["@codemirror/*", "@lezer/*", "dompurify", "turndown"],
  })
  const raw = result.outputFiles[0].contents, size = gzipSync(raw).length
  console.log(name.padEnd(20), raw.length, "bytes,", size, "gzip, limit", limit)
  assert.ok(size <= limit, name + " exceeds gzip budget by " + (size - limit) + " bytes")
}
