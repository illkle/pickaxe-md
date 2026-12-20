import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"
import { conceal, touchesInline } from "./markers.js"
import { highlightColor } from "./colors.js"

const hidden = Decoration.replace({ previewPrefix: true })
const shown = Decoration.mark({ class: "cm-lp-mark" })
const styles = new Map([
  ["StrongEmphasis", "strong"], ["Emphasis", "em"], ["InlineCode", "code"],
  ["Strikethrough", "strike"], ["Highlight", "highlight"],
])

export const inline: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-strong": { fontWeight: "600" },
    ".cm-lp-em": { fontStyle: "italic" },
    ".cm-lp-strike": { textDecoration: "line-through" },
    ".cm-lp-highlight": { backgroundColor: "var(--cm-lp-color, light-dark(#e0ac004d,#e0de714d))" },
    ".cm-lp-code": {
      fontFamily: "ui-monospace, monospace", fontSize: "0.875em", padding: "0.15em 0.3em",
      backgroundColor: "light-dark(#fafafa,#232323)",
      borderRadius: "3px",
    },
  }),
  decorate(ref, state, ranges) {
    if (ref.name === "Escape") {
      const line = state.doc.lineAt(ref.from)
      const active = state.selection.ranges.some(r => r.from <= line.to && r.to >= line.from)
      ranges.push((active ? shown : hidden).range(ref.from, ref.from + 1))
      return
    }
    const style = styles.get(ref.name)
    if (!style) return
    const node = ref.node
    const open = node.firstChild, close = node.lastChild
    if (!open || !close || open.to >= close.from) return
    const color = style === "highlight" ? highlightColor(state.doc.sliceString(open.to, open.to + 2)) : undefined
    const start = open.to + (color?.symbol.length ?? 0)
    const mark = Decoration.mark({
      class: "cm-lp-" + style,
      attributes: color ? { style: "--cm-lp-color:" + color.background } : undefined,
    })
    const active = touchesInline(ref, state)
    if (style === "highlight" && active) ranges.push(mark.range(ref.from, ref.to))
    else if (start < close.from) ranges.push(mark.range(start, close.from))
    if (active) ranges.push(shown.range(open.from, start), shown.range(close.from, close.to))
    else conceal(ranges, open.from, start, close.from, close.to)
  },
}
