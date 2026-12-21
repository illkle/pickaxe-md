import { Decoration, EditorView } from "@codemirror/view"
import { previewSelection, type PreviewFeature } from "./index.js"
import { conceal, measuringInline, touchesInline } from "./markers.js"
import { highlightColor } from "./colors.js"
import { formattingSpans } from "./inline-runs.js"
import { literalInline, markStyled } from "./inline-literals.js"

const hidden = Decoration.replace({ previewPrefix: true })
const emptyCode = Decoration.replace({ previewEmptyMark: true })
const shown = Decoration.mark({ class: "cm-lp-mark cm-lp-inline-mark" })
const escape = Decoration.mark({ class: "cm-lp-mark" })
const runStyles = { bold: "strong", italic: "em", strikethrough: "strike", highlight: "highlight" }
const styles = new Map([
  ["StrongEmphasis", "strong"], ["Emphasis", "em"], ["InlineCode", "code"],
  ["Strikethrough", "strike"], ["Highlight", "highlight"],
  ["OpenItalic", "em"], ["OpenStrong", "strong"],
  ["OpenHighlight", "highlight"], ["OpenStrike", "strike"], ["OpenCode", "code"],
])

export const inline: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-mark.cm-lp-inline-mark": { color: "inherit" },
    ".cm-lp-strong": { fontWeight: "var(--cm-lp-strong-weight, 600)" },
    ".cm-lp-em": { fontStyle: "italic" },
    ".cm-lp-strike": { textDecoration: "line-through" },
    ".cm-lp-highlight": { backgroundColor: "var(--cm-lp-color, light-dark(#e0ac004d,#e0de714d))" },
    ".cm-lp-code.cm-lp-raw-code": { paddingInline: "0" },
    ".cm-lp-code": {
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.875em", padding: "0.15em 0.3em",
      backgroundColor: "light-dark(#fafafa,#232323)",
      borderRadius: "4px", boxDecorationBreak: "clone",
    },
  }),
  decorate(ref, state, ranges) {
    if (ref.name === "Escape") {
      const line = state.doc.lineAt(ref.from)
      const active = !state.field(measuringInline, false) && previewSelection(state).ranges.some(r => r.from <= line.to && r.to >= line.from)
      ranges.push((active ? escape : hidden).range(ref.from, ref.from + 1))
      return
    }
    if (ref.name === "FormattingRun") {
      const spans = formattingSpans(ref.node)
      for (const part of spans) {
        const color = part.kind === "highlight" ? highlightColor(state.sliceDoc(part.start, part.start + 2)) : null
        const mark = Decoration.mark({
          class: "cm-lp-" + runStyles[part.kind],
          attributes: color ? { style: "--cm-lp-color:" + color.background } : undefined,
        })
        markStyled(state, ranges, mark, part.from, part.to)
        part.start += color?.symbol.length ?? 0
      }
      const seen = new Set<number>()
      for (const part of spans) {
        const { from, start, end, to } = part
        // A shared marker can be visible on one line while its mate
        // stays hidden on the next. Only hidden edges can move a selection.
        const open = touchesInline(ref, state, from)
        const close = end < to && touchesInline(ref, state, end)
        const pair = { from, start: open ? from : start, end: close ? to : end, to }
        for (const [left, right] of [[from, start], [end, to]]) {
          if (left === right || seen.has(left)) continue
          seen.add(left)
          const active = left === from ? open : close
          ranges.push((active ? shown : Decoration.replace({ previewPair: pair })).range(left, right))
        }
      }
      return
    }
    const style = styles.get(ref.name)
    if (!style) return
    const node = ref.node
    if (literalInline(node)) return
    const open = node.firstChild, close = node.lastChild
    if (!open || !close) return
    const end = open.name === "OpenMark" ? node.to : close.from
    if (open.to > end) return
    const color = style === "highlight" ? highlightColor(state.doc.sliceString(open.to, open.to + 2)) : undefined
    const start = open.to + (color?.symbol.length ?? 0)
    const mark = Decoration.mark({
      class: "cm-lp-" + style,
      attributes: color ? { style: "--cm-lp-color:" + color.background } : undefined,
    })
    const active = touchesInline(ref, state)
    const closing = end < node.to && touchesInline(ref, state, end)
    if (style === "code" && active)
      markStyled(state, ranges, Decoration.mark({ class: "cm-lp-code cm-lp-raw-code" }), ref.from, ref.to)
    else {
      const from = active ? ref.from : start, to = closing ? ref.to : end
      markStyled(state, ranges, mark, from, to)
    }
    if (active) ranges.push(shown.range(open.from, start))
    if (closing) ranges.push(shown.range(end, node.to))
    if (!active && start === node.to && node.name === "OpenCode") ranges.push(emptyCode.range(open.from, node.to))
    else if (!active || !closing) conceal(ranges, open.from, active ? open.from : start, closing ? node.to : end, node.to)
  },
}
