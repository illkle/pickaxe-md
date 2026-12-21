import assert from "node:assert/strict"
import { test } from "node:test"
import { build } from "esbuild"

const modules = ["headings", "inline", "tasks", "lists", "blocks", "links", "syntax", "editor"]
for (const feature of [null, ...modules, "core"]) {
  test(`bundle with ${feature ?? "engine only"} does not import unrelated modules`, async () => {
    const name = feature === "syntax" ? "coreSyntax" : feature === "editor" ? "editorOptions" : feature
    const source = [
      'export { livePreview } from "pickaxe-md"',
      feature ? `export { ${name} } from "pickaxe-md/${feature}"` : "",
    ].join("\n")
    const external = ["@codemirror/view", "@codemirror/language", "@codemirror/state", "@lezer/common"]
    if (feature === "core" || feature === "syntax") external.push("@lezer/markdown")
    if (feature === "core" || feature === "editor") external.push("@codemirror/commands", "@codemirror/autocomplete")
    if (feature === "core") external.push("@codemirror/lang-markdown")
    const result = await build({
      stdin: { contents: source, resolveDir: process.cwd() },
      format: "esm", bundle: true, write: false, metafile: true, external,
    })
    const expected = ["dist/index.js", "<stdin>"]
    if (feature === "core") expected.push("dist/indented-code.js", "dist/syntax-motion.js", "dist/paragraph.js", "dist/appearance.js", "dist/source.js", "dist/paste.js", "dist/inline-editor.js", ...modules.map(m => `dist/${m}.js`))
    if (feature === "links" || feature === "blocks") expected.push("dist/inline-editor.js")
    if (feature === "core" || feature === "tasks") expected.push("dist/checkbox.js")
    if (feature === "core" || feature === "syntax") expected.push("dist/setext.js", "dist/reading-syntax.js", "dist/long-code.js", "dist/list-margin.js", "dist/comment-lines.js")
    if (["headings","tasks","lists","blocks","editor","core","inline"].includes(feature)) expected.push("dist/line-context.js")
    if (["blocks","core","editor","headings","inline"].includes(feature)) expected.push("dist/quote-context.js")
    if (["blocks","core"].includes(feature)) expected.push("dist/preview-blocks.js", "dist/static-block.js")
    if (feature === "core" || feature === "headings") expected.push("dist/heading-styles.js")
    if (["syntax", "links", "core"].includes(feature)) expected.push("dist/inline-tokens.js", "dist/definition.js")
    if (feature === "core" || feature === "links") expected.push("dist/link-reference.js")
    if (["lists","editor","core"].includes(feature)) expected.push("dist/direction.js")
    if (["lists","editor","core"].includes(feature)) expected.push("dist/indent.js")
    if (["lists","core"].includes(feature)) expected.push("dist/list-editing.js")
    if (["inline","links","blocks","lists","core"].includes(feature)) expected.push("dist/markers.js", "dist/dom-selection.js")
    if (["inline","editor","core"].includes(feature)) expected.push("dist/colors.js", "dist/inline-literals.js", "dist/continued-formatting.js")
    if (["syntax","inline","editor","core"].includes(feature)) expected.push("dist/inline-runs.js", "dist/html-tags.js")
    if (["editor","core"].includes(feature)) expected.push("dist/format.js", "dist/format-ranges.js", "dist/format-state.js")
    if (feature) expected.push(`dist/${feature}.js`)
    assert.deepEqual(Object.keys(result.metafile.inputs).sort(), expected.sort())
  })
}

for (const name of ["folding", "code", "picker", "internal", "callouts", "footnotes", "images", "html", "tables", "context-menu", "clipboard"]) {
  test("optional import isolation for " + name, async () => {
    const result = await build({
      stdin: { contents: "export * from 'pickaxe-md/" + name + "'", resolveDir: process.cwd() },
      format: "esm", bundle: true, write: false, metafile: true,
      external: ["@codemirror/*", "@lezer/*", "dompurify", "turndown"],
    })
    const allowed = new Set(["<stdin>", "dist/index.js", "dist/" + name + ".js"])
    if (["html","callouts","tables","images"].includes(name)) allowed.add("dist/preview-blocks.js")
    if (["footnotes","internal","picker","callouts","html","tables","images","code"].includes(name)) allowed.add("dist/markers.js")
    if (["picker","tables","callouts"].includes(name)) allowed.add("dist/menu.js")
    if (["images", "callouts", "tables", "context-menu"].includes(name)) allowed.add("dist/block-menu.js")
    if (["images", "tables", "context-menu", "html"].includes(name)) allowed.add("dist/icon.js")
    if (["code", "context-menu", "tables"].includes(name)) allowed.add("dist/inline-tokens.js")
    if (["folding","tables","callouts","context-menu"].includes(name)) {
      allowed.add("dist/line-context.js")
      allowed.add("dist/quote-context.js")
    }
    if (["footnotes", "tables", "clipboard", "callouts"].includes(name)) allowed.add("dist/reading-syntax.js")
    if (["footnotes", "clipboard", "callouts", "tables"].includes(name)) allowed.add("dist/definition.js")
    if (name === "code") {
      allowed.add("dist/quoted-code.js")
      allowed.add("dist/reading-syntax.js")
    }
    if (name === "images") allowed.add("dist/image-viewer.js")
    if (name === "callouts") {
      for (const helper of ["callout-menu", "callout-body", "callout-parser", "callout-text", "checkbox", "icon"]) allowed.add("dist/" + helper + ".js")
    }
    if (["tables", "code", "callouts", "html"].includes(name)) allowed.add("dist/static-block.js")
    // Callouts and HTML share the parent editor facet for Shift-click from a nested cell.
    if (["images", "internal", "footnotes", "html", "callouts"].includes(name)) allowed.add("dist/inline-editor.js")
    if (name === "internal") allowed.add("dist/link-completion.js")
    if (name === "internal" || name === "footnotes") allowed.add("dist/link-preview.js")
    if (["footnotes", "callouts", "tables", "clipboard"].includes(name)) allowed.add("dist/comment-lines.js")
    if (["callouts", "tables", "clipboard"].includes(name)) allowed.add("dist/list-margin.js")
    if (name === "footnotes" || name === "tables") allowed.add("dist/inline-note.js")
    if (name === "picker") allowed.add("dist/colors.js")
    if (name === "folding") allowed.add("dist/indent.js")
    if (name === "html") {
      for (const helper of ["paste", "html-tags", "html-preview", "heading-styles"]) allowed.add("dist/" + helper + ".js")
    }
    if (name === "context-menu" || name === "tables") {
      for (const helper of ["paste", "format", "format-ranges", "colors", "inline-literals", "continued-formatting", "inline-runs", "html-tags", "menu", "menu-icons", "format-state", "text-menu", "menu-target", "link-reference", "inline-editor", "markers"])
        allowed.add("dist/" + helper + ".js")
    }
    if (name === "context-menu") {
      for (const helper of ["paragraph", "list-editing", "indent"]) allowed.add("dist/" + helper + ".js")
    }
    if (name === "clipboard") allowed.add("dist/paste.js")
    if (name === "clipboard" || name === "callouts") {
      for (const helper of ["colors", "html-tags", "inline-editor", "inline-note", "inline-runs", "inline-tokens",
        "markers", "rendered-inline", "rendered-text", "setext", "static-block", "syntax"])
        allowed.add("dist/" + helper + ".js")
    }
    if (name === "tables") {
      for (const helper of ["direction", "inline-editor", "syntax", "setext", "table-syntax", "table-model", "table-menu", "table-tools", "table-clipboard", "table-cell", "table-grid",
        "table-selection", "table-navigation", "table-drag", "table-editing", "rendered-inline", "rendered-text"])
        allowed.add("dist/" + helper + ".js")
    }
    if (name === "code" || allowed.has("dist/syntax.js")) allowed.add("dist/long-code.js")
    if (name === "folding" || allowed.has("dist/markers.js")) allowed.add("dist/dom-selection.js")
    const modules = Object.keys(result.metafile.inputs)
    assert.ok(modules.includes("dist/" + name + ".js"))
    assert.deepEqual(modules.filter(m => !allowed.has(m)), [])
  })
}
