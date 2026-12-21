import { javascriptLanguage } from "@codemirror/lang-javascript"
import { editorMenu } from "pickaxe-md/context-menu"
import { richCopy } from "pickaxe-md/clipboard"
import { core } from "pickaxe-md/core"
import { folding } from "pickaxe-md/folding"
import { codeBlocks } from "pickaxe-md/code"
import { highlightPicker } from "pickaxe-md/picker"
import { footnotes, insertFootnote } from "pickaxe-md/footnotes"
import { internalLinks } from "pickaxe-md/internal"
import { images } from "pickaxe-md/images"
import { callouts, insertCallout } from "pickaxe-md/callouts"
import { richPaste, htmlBlocks } from "pickaxe-md/html"
import { createTables, insertTable } from "pickaxe-md/tables"

export function extensions(options, host = {}, tableOptions = {}) {
  const tables = createTables(tableOptions)
  return [
    core({
      ...options,
      codeLanguages: name => /^(js|javascript)$/i.test(name) ? javascriptLanguage : null,
      features: [codeBlocks, highlightPicker, footnotes, tables, internalLinks(host), images(host.image ?? (() => undefined))],
    }),
    editorMenu({ insert: { footnote: insertFootnote, table: insertTable, callout: insertCallout } }),
    folding, callouts, richCopy(), richPaste(), htmlBlocks(host.allowHTML ?? (() => true)),
  ]
}
