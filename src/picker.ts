import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { CoreFeature } from "./core.js"

const palette = ["", "🔴", "🟠", "🟡", "🟢", "🔵", "🟣"]
const names = ["Default", "Red", "Orange", "Yellow", "Green", "Blue", "Purple"]
class Swatch extends WidgetType {
  constructor(readonly color: string) { super() }
  eq(other: Swatch) { return this.color === other.color }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const select = doc.createElement("select")
    select.className = "cm-lp-swatch"
    select.setAttribute("aria-label", "Highlight color")
    for (const [index, color] of palette.entries()) {
      const option = doc.createElement("option")
      option.value = color
      option.textContent = names[index]
      select.append(option)
    }
    select.value = this.color
    if (!this.color) select.classList.add("cm-lp-default")
    select.style.background = ["#f3d16b","#f44336","#ff9800","#ffdb00","#4caf50","#2196f3","#ab47bc"][palette.indexOf(this.color)]
    select.onchange = () => {
      if (view.state.readOnly) return
      const from = view.posAtDOM(select)
      const insert = select.value
      select.value = this.color
      view.dispatch({ changes: { from, to: from + this.color.length, insert }, userEvent: "input.color" })
      view.focus()
    }
    return select
  }
}

export const highlightPicker: CoreFeature = {
  inline: true,
  reveal: "never",
  theme: EditorView.baseTheme({
    "select.cm-lp-swatch": { appearance: "none", borderRadius: "50%", width: "1em", height: "1em",
      fontSize: ".8em", color: "transparent", cursor: "pointer", border: "none", marginInline: ".2em" },
    ".cm-lp-swatch.cm-lp-default": { marginInlineStart: "-1.2em" },
    ".cm-lp-swatch.cm-lp-default:not(:hover):not(:focus)": { opacity: "0" },
    ".cm-lp-swatch option": { color: "CanvasText", background: "Canvas" },
  }),
  decorate(node, state, ranges) {
    if (node.name !== "Highlight" || state.readOnly || !state.selection.ranges.some(r => r.head >= node.from && r.head <= node.to)) return
    const from = node.from + 2
    const prefix = state.doc.sliceString(from, from + 2)
    const color = palette.includes(prefix) ? prefix : ""
    const widget = new Swatch(color)
    ranges.push(color ? Decoration.replace({ widget }).range(from, from + color.length)
                      : Decoration.widget({ widget, side: -1 }).range(from))
  },
}
