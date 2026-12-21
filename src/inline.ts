import { Decoration, EditorView } from "@codemirror/view"
import { previewSelection, type PreviewFeature } from "./index.js"
import { conceal, measuringInline, touchesInline } from "./markers.js"
import { highlightColor } from "./colors.js"

const hidden = Decoration.replace({ previewPrefix: true })
const shown = Decoration.mark({ class: "cm-lp-mark" })
const styles = new Map([
  ["StrongEmphasis", "strong"], ["Emphasis", "em"], ["InlineCode", "code"],
  ["Strikethrough", "strike"], ["Highlight", "highlight"],
  ["OpenItalic", "em"], ["OpenStrong", "strong"], ["OpenBoth", "em cm-lp-strong"],
  ["OpenHighlight", "highlight"], ["OpenStrike", "strike"], ["OpenCode", "code"],
])

export const inline: PreviewFeature = {
  reveal: "never",
  theme: EditorView.baseTheme({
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
      ranges.push((active ? shown : hidden).range(ref.from, ref.from + 1))
      return
    }
    const style = styles.get(ref.name)
    if (!style) return
    const node = ref.node
    // Emphasis cannot start a second run of the same style just by
    // switching delimiter characters, e.g. *one _two_ three*.
    if (style === "em" || style === "strong") {
      for (let p = node.parent; p; p = p.parent) {
        if (styles.get(p.name) === style || p.name === "OpenBoth") return
      }
    }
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
      ranges.push(Decoration.mark({ class: "cm-lp-code cm-lp-raw-code" }).range(ref.from, ref.to))
    else {
      const from = active ? ref.from : start, to = closing ? ref.to : end
      if (from < to) ranges.push(mark.range(from, to))
    }
    if (active) ranges.push(shown.range(open.from, start))
    if (closing) ranges.push(shown.range(end, node.to))
    if (!active || !closing) conceal(ranges, open.from, active ? open.from : start, closing ? node.to : end, node.to)
  },
}
