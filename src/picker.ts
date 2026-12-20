import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { CoreFeature } from "./core.js"
import { highlightColor, palette } from "./colors.js"
import { touchesInline } from "./markers.js"
import { closePopup, menuTheme, popup } from "./menu.js"

const cleanup = new WeakMap<HTMLElement, () => void>()
class Swatch extends WidgetType {
  constructor(readonly prefix: string) { super() }
  eq(other: Swatch) { return this.prefix === other.prefix }
  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement("button")
    const selected = highlightColor(this.prefix)
    button.type = "button"
    button.className = "cm-lp-swatch" + (this.prefix ? "" : " cm-lp-default")
    button.setAttribute("aria-label", "Highlight color")
    button.setAttribute("aria-haspopup", "menu")
    button.title = "Highlight color"
    button.style.backgroundColor = selected.color
    button.onmousedown = e => e.preventDefault()
    button.onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !view.state.selection.main.empty) return
      closePopup(view)
      const items = palette.map(item => ({
        id: item.label.toLowerCase(), label: item.label, checked: selected === item,
        swatch: item.symbol ? item.color : undefined,
        run: () => {
          if (!button.isConnected || view.state.readOnly || item.symbol === this.prefix) return
          const from = view.posAtDOM(button) + (this.prefix ? 0 : 2)
          view.dispatch({ changes: { from, to: from + this.prefix.length, insert: item.symbol }, userEvent: "input.color" })
          view.focus()
        },
      }))
      const close = popup(view, items, event, button, "picker", "Highlight color", !event.detail, () => view.focus())
      if (close) cleanup.set(button, close)
    }
    return button
  }
  destroy(dom: HTMLElement) { cleanup.get(dom)?.() }
}

export const highlightPicker: CoreFeature = {
  inline: true,
  reveal: "never",
  theme: [menuTheme, EditorView.baseTheme({
    "button.cm-lp-swatch": { appearance: "none", borderRadius: "50%", width: ".9em", height: ".9em",
      fontSize: "inherit", cursor: "pointer", margin: "0", padding: "0", verticalAlign: "-.1em", border: ".1em solid transparent",
      boxSizing: "border-box", boxShadow: "inset 0 0 0 1px #8883", backgroundClip: "padding-box" },
    ".cm-lp-swatch.cm-lp-default": { position: "absolute", transform: "translate(12%, .3em)" },
    ".cm-lp-swatch.cm-lp-default:dir(rtl)": { transform: "translate(-12%, .3em)" },
    ".cm-lp-swatch.cm-lp-default:not(:hover):not(:focus)": { opacity: "0" },
  })],
  decorate(node, state, ranges) {
    if (node.name !== "Highlight" && node.name !== "OpenHighlight" || state.readOnly || !touchesInline(node, state)) return
    const from = node.from + 2
    const text = state.doc.sliceString(from, from + 2)
    const prefix = highlightColor(text).symbol ? text : ""
    const widget = new Swatch(prefix)
    ranges.push(prefix ? Decoration.replace({ widget }).range(from, from + prefix.length)
      : Decoration.widget({ widget, side: 1 }).range(node.from))
  },
}
