import type { SyntaxNode } from "@lezer/common"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

function insideList(node: SyntaxNode) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.name === "ListItem") return true
  }
  return false
}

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
const marker = Decoration.replace({})
const comment = Decoration.mark({ class: "cm-lp-comment" })

export const blocks: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-rule": {
      display: "inline-block", width: "100%", borderTop: "2px solid var(--cm-lp-border, #8885)", verticalAlign: "middle",
    },
    ".cm-lp-quote": { color: "var(--cm-lp-quote-color, inherit)" },
    ".cm-line.cm-lp-quote-row": { position: "relative" },
    ".cm-line.cm-lp-quote-row:not(.cm-lp-quote-editing)": { paddingInlineStart: "calc(6px + var(--cm-lp-inset))" },
    ".cm-lp-quote-row::after": {
      content: '""', position: "absolute", insetBlock: "0", insetInlineStart: "6px",
      width: "var(--cm-lp-inset)", pointerEvents: "none",
      background: "repeating-linear-gradient(to right, var(--cm-lp-interactive, #8b5cf6) 0 2px, transparent 2px .875em)",
    },
    ".cm-lp-quote-row:dir(rtl)::after": { transform: "scaleX(-1)" },
    ".cm-lp-quote-marker": { color: "transparent", borderInlineStart: "2px solid var(--cm-lp-interactive, #8b5cf6)" },
    ".cm-lp-comment": { opacity: "0.6" },
  }),
  // A logical line can wrap or continue a quote without another explicit marker.
  decorateLine(line, tree, ranges, active) {
    let depth = 0
    for (let n: SyntaxNode | null = tree.resolveInner(line.to, -1); n; n = n.parent) {
      if (n.name === "Blockquote") depth++
      if (depth && n.name === "ListItem") return
    }
    if (depth && line.length) {
      ranges.push(Decoration.line({ attributes: {
        class: active && /^\s*>/.test(line.text) ? "cm-lp-quote-row cm-lp-quote-editing" : "cm-lp-quote-row",
        style: `--cm-lp-inset:${depth * 0.875}em`,
      } }).range(line.from))
    }
  },
  decorate(node, state, ranges) {
    const { name, from, to } = node
    if (name === "InlineComment" || name === "BlockComment") {
      ranges.push(comment.range(from, to))
    } else if (name === "Blockquote") {
      ranges.push(quote.range(from, to))
    } else if (name === "QuoteMark" || name === "HorizontalRule") {
      const line = state.doc.lineAt(from)
      if (state.selection.ranges.some(r => r.from <= line.to && r.to >= line.from)) {
        if (name === "QuoteMark") ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(from, to))
        return
      }
      if (name === "HorizontalRule") {
        ranges.push(divider.range(from, to))
        return
      }
      if (!insideList(node.node)) {
        const space = /[ \t]/.test(state.doc.sliceString(to, to + 1))
        ranges.push(marker.range(from, to + (space ? 1 : 0)))
      } else {
        ranges.push(Decoration.mark({ class: "cm-lp-quote-marker" }).range(from, to))
      }
    }
  },
}
