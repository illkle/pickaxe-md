import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const pkg = "pickaxe-md"
for (const feature of [null, "headings", "inline", "tasks", "lists", "core"]) {
  test(`bundle with ${feature ?? "engine only"} does not import unrelated modules`, async () => {
    const source = [
      `export { livePreview } from "${pkg}"`,
      feature ? `export { ${feature} } from "${pkg}/${feature}"` : "",
    ].join("\n")
    const result = await build({
      stdin: { contents: source, resolveDir: process.cwd() },
      format: "esm",
      bundle: true,
      write: false,
      metafile: true,
      external: ["@codemirror/view", "@codemirror/language", "@codemirror/state",
        ...(feature === "core" ? ["@codemirror/lang-markdown", "@lezer/markdown"] : [])],
    })
    const expected = ["dist/index.js", "<stdin>"]
    if (feature === "core") expected.push("dist/headings.js", "dist/inline.js", "dist/lists.js", "dist/tasks.js")
    if (feature) expected.push(`dist/${feature}.js`)
    assert.deepEqual(Object.keys(result.metafile.inputs).sort(), expected.sort())
  })
}
