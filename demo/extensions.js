import { javascriptLanguage } from "@codemirror/lang-javascript"
import { core } from "pickaxe-md/core"
import { folding } from "pickaxe-md/folding"
import { codeBlocks } from "pickaxe-md/code"
import { highlightPicker } from "pickaxe-md/picker"
import { footnotes } from "pickaxe-md/footnotes"
import { internalLinks } from "pickaxe-md/internal"
import { images } from "pickaxe-md/images"
import { callouts } from "pickaxe-md/callouts"
import { richPaste, htmlBlocks } from "pickaxe-md/html"
import { tables } from "pickaxe-md/tables"

export function extensions(options, host = {}) {
  return [
    core({
      ...options,
      codeLanguages: name => /^(js|javascript)$/i.test(name) ? javascriptLanguage : null,
      features: [codeBlocks, highlightPicker, footnotes, tables, internalLinks(host), images(host.image ?? (() => undefined))],
    }),
    folding, callouts, richPaste(), htmlBlocks(() => true),
  ]
}
