import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

class Rule extends WidgetType {
  toDOM(view: EditorView) {
    const rule = view.dom.ownerDocument.createElement("span")
    rule.className = "cm-lp-rule"
    rule.setAttribute("role", "separator")
    return rule
  }

  ignoreEvent() { return false }
}

const divider = Decoration.replace({ widget: new Rule() })
const quote = Decoration.mark({ class: "cm-lp-quote" })
const marker = Decoration.mark({ class: "cm-lp-quote-marker" })
const comment = Decoration.mark({ class: "cm-lp-comment" })

export const blocks: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-rule": {
      display: "inline-block", width: "100%", borderTop: "1px solid currentColor",
      opacity: "0.35", verticalAlign: "middle",
    },
    ".cm-lp-quote": { color: "var(--cm-lp-quote-color, color-mix(in srgb, currentColor 88%, #8472cc))" },
    ".cm-lp-quote-marker": {
      color: "transparent", background: "linear-gradient(#8472cc, #8472cc) center / 2px 100% no-repeat",
    },
    ".cm-lp-comment": { opacity: "0.6" },
  }),
  decorate(node, state, ranges) {
    const { name, from, to } = node
    if (name === "InlineComment" || name === "BlockComment") {
      ranges.push(comment.range(from, to))
    } else if (name === "Blockquote") {
      ranges.push(quote.range(from, to))
    } else if (name === "QuoteMark" || name === "HorizontalRule") {
      const line = state.doc.lineAt(from)
      if (state.selection.ranges.some(r => r.from <= line.to && r.to >= line.from)) return
      ranges.push((name === "QuoteMark" ? marker : divider).range(from, to))
    }
  },
}
