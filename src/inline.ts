import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

const hidden = Decoration.replace({})
const styles = new Map([
  ["StrongEmphasis", "strong"], ["Emphasis", "em"], ["InlineCode", "code"],
  ["Strikethrough", "strike"], ["Highlight", "highlight"],
])
const colors = new Map([
  ["🔴", "#f4433666"], ["🟠", "#ff980066"], ["🟡", "#ffdb0066"],
  ["🟢", "#4caf5066"], ["🔵", "#2196f366"], ["🟣", "#ab47bc66"],
])

export const inline: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-lp-strong": { fontWeight: "700" },
    ".cm-lp-em": { fontStyle: "italic" },
    ".cm-lp-strike": { textDecoration: "line-through" },
    ".cm-lp-highlight": { backgroundColor: "var(--cm-lp-color, #ffdb0066)" },
    ".cm-lp-code": {
      fontFamily: "monospace",
      backgroundColor: "rgba(128, 128, 128, .15)",
      borderRadius: "3px",
    },
  }),
  decorate(ref, state, ranges) {
    if (ref.name === "Escape") {
      if (!state.selection.ranges.some(r => r.from <= ref.to && r.to >= ref.from)) {
        ranges.push(hidden.range(ref.from, ref.from + 1))
      }
      return
    }
    const style = styles.get(ref.name)
    if (!style) return
    const node = ref.node
    const open = node.firstChild, close = node.lastChild
    if (!open || !close || open.to >= close.from) return
    const color = style === "highlight" && colors.get(state.doc.sliceString(open.to, open.to + 2))
    const start = open.to + (color ? 2 : 0)
    if (start >= close.from) return
    const mark = Decoration.mark({
      class: "cm-lp-" + style,
      attributes: color ? { style: "--cm-lp-color:" + color } : undefined,
    })
    ranges.push(mark.range(start, close.from))
    if (!state.selection.ranges.some(r => r.from <= ref.to && r.to >= ref.from)) {
      ranges.push(hidden.range(open.from, start), hidden.range(close.from, close.to))
    }
  },
}
