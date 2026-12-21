import { syntaxTree } from "@codemirror/language"
import type { Text } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { previewMode, previewRanges, type PreviewFeature } from "./index.js"
import { touchesInline } from "./markers.js"
import { previewBlocks } from "./preview-blocks.js"
import { containersChanged, containerSource, insideContainer } from "./static-block.js"
import { commentStart, quoteStart } from "./line-context.js"
import { quoteDepth } from "./quote-context.js"

// Inside a list label, a run such as '---' is ordinary text. A
// continuation becomes a divider only after a blank line.
export function listRule(node: SyntaxNode, doc: Text) {
  if (node.parent?.name !== "ListItem") return false
  const line = doc.lineAt(node.from)
  return node.parent.from >= line.from || line.number > 1 && !!doc.line(line.number - 1).text.trim()
}

class Rule extends WidgetType {
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const rule = doc.createElement("div")
    rule.className = "cm-line cm-lp-rule-row"
    const hr = doc.createElement("hr")
    hr.className = "cm-lp-rule"
    // Provide a native line break for browser selections that start on the rule.
    rule.append(doc.createElement("br"), hr)
    rule.onclick = () => {
      // Resolve the position at click time. A change above the divider
      // can move it while CodeMirror keeps the same widget in the DOM.
      const line = view.state.doc.lineAt(view.posAtDOM(rule))
      view.focus()
      view.dispatch({ selection: { anchor: line.to, head: line.from }, userEvent: "select" })
    }
    return rule
  }

  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
}

// A divider occupies its own visual line. Any indentation or quote
// prefix before it stays editable without revealing the rule itself.
const divider = Decoration.replace({ widget: new Rule(), block: true, renderedLine: true })
const dividers = previewBlocks(["HorizontalRule", "SetextHeading2"], (node, state, ranges, _wrappers, boundary) => {
  // A line of dashes following lazy quote text is a divider even when
  // Lezer closed the quote earlier and parsed a Setext heading.
  if (node.name === "SetextHeading2") {
    const marker = node.getChild("HeaderMark")
    if (!marker || marker.to - marker.from < 3 || !quoteDepth(state.doc, syntaxTree(state), state.doc.lineAt(node.from))) return
    node = marker
    boundary(marker.from)
  }
  if (listRule(node, state.doc) || insideContainer(state, node)) return
  const { from, to } = node, line = state.doc.lineAt(from)
  const raw = previewMode(state) === "source" || state.facet(containerSource).some(test => test(state, node)) ||
    previewRanges(state).some(r => r.from <= to && r.to >= from)
  if (!raw) ranges.push(divider.range(from, to))
  if (raw || line.from < from) {
    ranges.push(Decoration.line({ attributes: {
      class: "cm-lp-rule-source", style: "--cm-lp-rule-prefix:" + (raw ? from - line.from : 0) + "ch",
    } }).range(line.from))
  }
}, { source: true, local: true, changed: containersChanged })
const quote = Decoration.mark({ class: "cm-lp-quote" })
// Keep the marker's native advance so a click or an arrow can land on either
// side of '>' even while it is transparent.
const marker = Decoration.mark({ class: "cm-lp-quote-hidden" })
const innerMarker = Decoration.mark({ class: "cm-lp-quote-hidden cm-lp-quote-border" })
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
  theme: [dividers, EditorView.baseTheme({
    ".cm-line.cm-lp-rule-source": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
    ".cm-line.cm-lp-rule-source.cm-lp-hanging": { "--cm-lp-wrap": "var(--cm-lp-rule-prefix)" },
    ".cm-lp-raw-rule": { color: "var(--cm-lp-muted,#888)" },
    ".cm-lp-rule-row": { display: "flex", alignItems: "center", height: "1lh" },
    ".cm-lp-rule": {
      width: "100%", margin: 0, border: "none", borderTop: "2px solid var(--cm-lp-border, #8885)",
    },
    ".cm-lp-quote": { color: "var(--cm-lp-quote-color, inherit)" },
    ".cm-line.cm-lp-quote-row": { position: "relative" },
    ".cm-line.cm-lp-quote-prefix:not(.cm-lp-hanging)": {
      paddingInlineStart: "calc(6px + var(--cm-lp-inset))", paddingInlineEnd: "2px", textIndent: "calc(-1 * var(--cm-lp-inset))",
    },
    ".cm-lp-quote-hidden": { color: "transparent" },
    // The invisible second and later rails keep normal glyph metrics.
    ".cm-lp-quote-border": { fontStyle: "normal", fontWeight: "400" },
    ".cm-lp-quote-row::after": {
      content: '""', position: "absolute", insetBlock: "0", insetInlineStart: "6px",
      width: "var(--cm-lp-inset)", pointerEvents: "none",
      background: "repeating-linear-gradient(to right, var(--cm-lp-interactive, #8b5cf6) 0 2px, transparent 2px .875em)",
    },
    ".cm-lp-quote-row:dir(rtl)::after": { transform: "scaleX(-1)" },
    ".cm-lp-comment": { opacity: "0.6" },
  })],
  // A logical line can wrap or continue a quote without another explicit marker.
  decorateLine(line, tree, ranges, active, state) {
    for (let n: SyntaxNode | null = tree.resolve(line.from, 1); n; n = n.parent) {
      if (n.name === "BlockComment" && n.from <= line.from && n.to >= line.to) {
        const start = commentStart(tree, line, n.from, n.to)
        if (start === line.from) ranges.push(Decoration.line({ class: "cm-lp-comment" }).range(line.from))
        else if (start < line.to) ranges.push(comment.range(start, line.to))
        break
      }
    }
    const depth = quoteDepth(state.doc, tree, line)
    if (depth) {
      if (line.length) ranges.push(quote.range(line.from, line.to))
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
      if (to < end.to && (start.from === from || start.number !== end.number)) {
        const at = commentStart(syntaxTree(state), end, from, to)
        if (at < to) ranges.push(comment.range(at, to))
      }
    } else if (name === "HorizontalRule") {
      if (!listRule(node.node, state.doc)) ranges.push(Decoration.mark({ class: "cm-lp-raw-rule" }).range(from, to))
    } else if (name === "QuoteMark") {
      const line = state.doc.lineAt(from)
      if (node.node.parent?.name === "HTMLBlock" || !quoteStart(state.doc, node.node)) return
      if (previewRanges(state).some(r => r.from <= line.to && r.to >= line.from)) {
        ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(from, to))
        return
      }
      ranges.push((line.text.indexOf(">") === from - line.from ? marker : innerMarker).range(from, to))
    }
  },
}
