import { classHighlighter, highlightTree } from "@lezer/highlight"
import { Decoration, EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import type { PreviewFeature } from "./index.js"

/** Inject the optional parser via core({codeLanguages}). */
export const codeBlocks: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-line.cm-lp-code-line": {
      fontFamily: "ui-monospace, monospace", fontSize: ".875em",
      background: "rgba(128,128,128,.09)", paddingInline: "1em",
    },
    ".cm-lp-language": { textAlign: "end", fontSize: ".8em", fontFamily: "inherit" },
    ".cm-lp-fence": { color: "var(--cm-lp-muted,#888)", borderRadius: "4px" },
    ".cm-lp-code-line .tok-keyword": { color: "light-dark(#a32368,#f8a5d0)" },
    ".cm-lp-code-line .tok-number, .cm-lp-code-line .tok-bool": { color: "var(--cm-lp-accent,#986cde)" },
    ".cm-lp-code-line .tok-string": { color: "light-dark(#318741,#98ce82)" },
    ".cm-lp-code-line .tok-comment": { color: "var(--cm-lp-muted,#888)", fontStyle: "italic" },
    ".cm-lp-code-line .tok-operator": { color: "light-dark(#bb3333,#ed7070)" },
  }),
  decorateLine(line, tree, ranges, active) {
    for (let n: SyntaxNode | null = tree.resolve(line.from, 1); n; n = n.parent) {
      if (n.name !== "FencedCode" && n.name !== "CodeBlock") continue
      const mark = n.getChildren("CodeMark").find(m => m.from >= line.from && m.to <= line.to)
      const info = n.getChild("CodeInfo")
      const label = mark && !active && info && info.from >= line.from && info.to <= line.to
      const classes = "cm-lp-code-line" + (mark ? " cm-lp-fence" : "") + (label ? " cm-lp-language" : "")
      ranges.push(Decoration.line({ class: classes }).range(line.from))
      if (mark && !active) ranges.push(Decoration.replace({}).range(mark.from, mark.to))
      if (!mark) highlightTree(tree, classHighlighter, (from, to, cls) => {
        if (cls !== "tok-monospace") ranges.push(Decoration.mark({ class: cls }).range(from, to))
      }, line.from, line.to)
      break
    }
  },
  decorate() {},
}
