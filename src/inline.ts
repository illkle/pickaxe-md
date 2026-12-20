import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

const hidden = Decoration.replace({})
const styles = new Map([
  ["StrongEmphasis", Decoration.mark({ class: "cm-lp-strong" })],
  ["Emphasis", Decoration.mark({ class: "cm-lp-em" })],
  ["InlineCode", Decoration.mark({ class: "cm-lp-code" })],
])

export const inline: PreviewFeature = {
  theme: EditorView.baseTheme({
    ".cm-lp-strong": { fontWeight: "700" },
    ".cm-lp-em": { fontStyle: "italic" },
    ".cm-lp-code": {
      fontFamily: "monospace",
      backgroundColor: "rgba(128, 128, 128, .15)",
      borderRadius: "3px",
    },
  }),
  decorate(ref, _state, ranges) {
    const style = styles.get(ref.name)
    if (!style) return
    const mark = ref.name === "InlineCode" ? "CodeMark" : "EmphasisMark"
    const [open, close] = ref.node.getChildren(mark)
    if (!open || !close || open.to >= close.from) return
    ranges.push(hidden.range(open.from, open.to), style.range(open.to, close.from),
                hidden.range(close.from, close.to))
  },
}
