import type { Text } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { syntaxTree } from "@codemirror/language"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { previewSelection, type PreviewFeature } from "./index.js"
import { renderedLine, touchesInline } from "./markers.js"

function insideList(node: SyntaxNode) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.name === "ListItem") return true
  }
  return false
}

// Inside a list label, a run such as '---' is ordinary text. A
// continuation becomes a divider only after a blank line.
export function listRule(node: SyntaxNode, doc: Text) {
  if (node.parent?.name !== "ListItem") return false
  const line = doc.lineAt(node.from)
  return node.parent.from >= line.from || line.number > 1 && !!doc.line(line.number - 1).text.trim()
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
// Keep the marker's native advance so a click or an arrow can land on either
// side of '>' even while it is transparent.
const marker = Decoration.mark({ class: "cm-lp-quote-hidden" })
const hidden = Decoration.replace({})
const comment = Decoration.mark({ class: "cm-lp-comment" })

export const inlineComments: PreviewFeature = {
  reveal: "never",
  decorate(node, state, ranges) {
    if (node.name !== "InlineComment") return
    const { from, to } = node, parent = node.node.parent
    ranges.push(comment.range(from, to))
    // Comment punctuation is normally visible. Within a styled run
    // it follows the surrounding style's disclosure on each line.
    if (!parent || !/^(?:FormattingRun|Emphasis|StrongEmphasis|Highlight|Strikethrough|Open(?:Strong|Italic|Strike|Highlight))$/.test(parent.name)) return
    if (!touchesInline(parent, state, from)) ranges.push(hidden.range(from, from + 2))
    if (from + 4 <= to && state.sliceDoc(to - 2, to) === "%%" && !touchesInline(parent, state, to - 2))
      ranges.push(hidden.range(to - 2, to))
  },
}

export const blocks: PreviewFeature = {
  reveal: "never",
  theme: [renderedLine.of((state, line) =>
    syntaxTree(state).resolve(line.from, 1).name === "HorizontalRule" &&
    !previewSelection(state).ranges.some(r => r.from <= line.to && r.to >= line.from)), EditorView.baseTheme({
    ".cm-lp-raw-rule": { color: "var(--cm-lp-muted,#888)", lineHeight: "1", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
    ".cm-lp-rule": {
      display: "inline-block", width: "100%", borderTop: "2px solid var(--cm-lp-border, #8885)", verticalAlign: "middle",
    },
    ".cm-lp-quote": { color: "var(--cm-lp-quote-color, inherit)" },
    ".cm-line.cm-lp-quote-row": { position: "relative" },
    ".cm-line.cm-lp-quote-prefix:not(.cm-lp-hanging)": {
      paddingInlineStart: "calc(6px + var(--cm-lp-inset))", paddingInlineEnd: "2px", textIndent: "calc(-1 * var(--cm-lp-inset))",
    },
    ".cm-lp-quote-hidden": { color: "transparent" },
    ".cm-lp-quote-row::after": {
      content: '""', position: "absolute", insetBlock: "0", insetInlineStart: "6px",
      width: "var(--cm-lp-inset)", pointerEvents: "none",
      background: "repeating-linear-gradient(to right, var(--cm-lp-interactive, #8b5cf6) 0 2px, transparent 2px .875em)",
    },
    ".cm-lp-quote-row:dir(rtl)::after": { transform: "scaleX(-1)" },
    ".cm-lp-quote-marker": { color: "transparent", boxShadow: "inset 2px 0 var(--cm-lp-interactive,#8b5cf6)" },
    ".cm-lp-quote-marker:dir(rtl)": { boxShadow: "inset -2px 0 var(--cm-lp-interactive,#8b5cf6)" },
    ".cm-lp-comment": { opacity: "0.6" },
  })],
  // A logical line can wrap or continue a quote without another explicit marker.
  decorateLine(line, tree, ranges, active) {
    for (let n: SyntaxNode | null = tree.resolve(line.from, 1); n; n = n.parent) {
      if (n.name === "BlockComment" && n.from <= line.from && n.to >= line.to) {
        ranges.push(Decoration.line({ class: "cm-lp-comment" }).range(line.from))
        break
      }
    }
    let depth = 0
    for (let n: SyntaxNode | null = tree.resolveInner(line.to, -1); n; n = n.parent) {
      if (n.name === "Blockquote") depth++
      if (depth && n.name === "ListItem") return
    }
    if (depth && line.length) {
      ranges.push(Decoration.line({ attributes: {
        class: "cm-lp-quote-row" + (/^\s*>/.test(line.text) ? " cm-lp-quote-prefix" + (active ? " cm-lp-quote-editing" : "") : ""),
        style: `--cm-lp-inset:${depth * 0.875}em`,
      } }).range(line.from))
    }
  },
  decorate(node, state, ranges) {
    const { name, from, to } = node
    if (name === "InlineComment") {
      inlineComments.decorate(node, state, ranges)
    } else if (name === "BlockComment") {
      const start = state.doc.lineAt(from), end = state.doc.lineAt(to)
      if (from > start.from) ranges.push(comment.range(from, Math.min(to, start.to)))
      if (to < end.to && (start.from === from || start.number !== end.number)) ranges.push(comment.range(end.from, to))
    } else if (name === "Blockquote") {
      ranges.push(quote.range(from, to))
    } else if (name === "QuoteMark" || name === "HorizontalRule") {
      if (name === "HorizontalRule" && listRule(node.node, state.doc)) return
      const line = state.doc.lineAt(from)
      if (previewSelection(state).ranges.some(r => r.from <= line.to && r.to >= line.from)) {
        ranges.push(Decoration.mark({ class: name === "QuoteMark" ? "cm-lp-mark" : "cm-lp-raw-rule" }).range(from, to))
        return
      }
      if (name === "HorizontalRule") {
        ranges.push(divider.range(from, to))
        return
      }
      if (!insideList(node.node)) {
        ranges.push(marker.range(from, to))
      } else {
        ranges.push(Decoration.mark({ class: "cm-lp-quote-marker" }).range(from, to))
      }
    }
  },
}
