import { Text, StateEffect, StateField, type EditorState } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, type Command } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { previewBlocks } from "./preview-blocks.js"

const kinds: Record<string, [string, string]> = {
  note: ["✎", "#4285f4"], abstract: ["≡", "#26b9be"], info: ["ⓘ", "#318af7"],
  todo: ["☑", "#318af7"], tip: ["♨", "#37c9c7"], success: ["✓", "#3db670"],
  question: ["?", "#ecaa4a"], warning: ["⚠", "#eea045"], failure: ["×", "#eb5959"],
  danger: ["ϟ", "#eb5959"], bug: ["⚙", "#eb5959"], example: ["☷", "#a68af6"], quote: ["❝", "#999999"],
}
for (const [type, aliases] of Object.entries({
  abstract: ["summary","tldr"], tip: ["hint","important"], success: ["check","done"], question: ["help","faq"],
  warning: ["caution","attention"], failure: ["fail","missing"], danger: ["error"], quote: ["cite"],
})) for (const alias of aliases) kinds[alias] = kinds[type]

const toggle = StateEffect.define<{ pos: number, open: boolean }>()
const expanded = StateField.define<Map<number, boolean>>({
  create: () => new Map(),
  update(value, tr) {
    if (tr.docChanged) {
      const mapped = new Map<number, boolean>()
      value.forEach((v, pos) => mapped.set(tr.changes.mapPos(pos, 1), v))
      value = mapped
    }
    for (const effect of tr.effects) if (effect.is(toggle)) value = new Map(value).set(effect.value.pos, effect.value.open)
    return value
  },
})

class Title extends WidgetType {
  constructor(readonly label: string, readonly icon: string, readonly open: boolean | undefined) { super() }
  eq(other: Title) { return this.label === other.label && this.icon === other.icon && this.open === other.open }
  toDOM(view: EditorView) {
    const dom = view.dom.ownerDocument.createElement(this.open == null ? "span" : "button")
    dom.className = "cm-lp-callout-icon"
    dom.textContent = this.icon + " " + this.label + (this.open == null ? "" : this.open ? " ⌄" : " ›")
    if (this.open != null) {
      dom.setAttribute("type", "button")
      dom.setAttribute("aria-expanded", String(this.open))
      dom.setAttribute("aria-label", "Toggle callout")
      dom.onclick = () => {
        const pos = view.posAtDOM(dom)
        view.dispatch({ effects: toggle.of({ pos, open: !this.open }) })
      }
    }
    return dom
  }
  ignoreEvent() { return this.open != null }
}

function header(node: SyntaxNode, state: EditorState) {
  const line = state.doc.lineAt(node.from)
  const match = /^>\s*\[!([\w-]+)\]([+-]?)[ \t]*/.exec(line.text.slice(node.from - line.from))
  if (!match) return
  const start = node.from + match[0].indexOf("[")
  const end = node.from + match[0].length
  const type = match[1].toLowerCase()
  const [icon, color] = Object.hasOwn(kinds, type) ? kinds[type] : kinds.note
  const label = end === line.to ? type[0].toUpperCase() + type.slice(1) : ""
  const open = match[2] ? state.field(expanded).get(start) ?? (match[2] === "+") : undefined
  return { line, start, end, icon, color, label, open }
}

const display = previewBlocks("Blockquote", (node, state, ranges) => {
  const info = header(node, state)
  if (!info) return
  const { line, start, end, color, icon, label, open } = info
  const editing = state.selection.ranges.some(r => r.from <= line.to && r.to >= line.from)
  const hidden = open === false && !state.selection.ranges.some(r => r.from <= node.to && r.to > line.to)
  const last = hidden ? line.number : state.doc.lineAt(node.to).number
  let depth = 1
  for (let parent = node.parent; parent; parent = parent.parent)
    if (parent.name === "Blockquote" && header(parent, state)) depth++
  for (let i = line.number; i <= last; i++) {
    const cls = "cm-lp-callout" + (i === line.number ? " cm-lp-callout-title" : "") + (i === last ? " cm-lp-callout-end" : "")
    ranges.push(Decoration.line({ attributes: { class: cls,
      style: "--lp-tint:" + color + ";--lp-depth:" + depth } }).range(state.doc.line(i).from))
  }
  if (!editing) {
    ranges.push(Decoration.replace({ widget: new Title(label, icon, open) }).range(start, end))
  }
  if (hidden && line.to < node.to) ranges.push(Decoration.replace({}).range(line.to, node.to))
})

export const callouts = [expanded, display, EditorView.baseTheme({
  ".cm-line.cm-lp-callout.cm-lp-quote-row": {
    marginInline: "calc((var(--lp-depth) - 1) * 1.5em)", paddingInline: "1.5em", backgroundColor: "color-mix(in srgb, var(--lp-tint) 10%, transparent)",
  },
  ".cm-line.cm-lp-callout.cm-lp-quote-row:not(.cm-lp-quote-editing)": { paddingInlineStart: "1.5em" },
  ".cm-lp-callout.cm-lp-quote-row::after": { display: "none" },
  ".cm-line.cm-lp-callout-title": { fontWeight: "600", color: "var(--lp-tint)", paddingBlock: ".65em", borderRadius: "5px 5px 0 0" },
  ".cm-line.cm-lp-callout-end": { paddingBlockEnd: ".75em", borderEndStartRadius: "5px", borderEndEndRadius: "5px" },
  ".cm-lp-callout-icon": { color: "inherit", background: "none", border: "none", font: "inherit", padding: "0 .35em 0 0" },
  "button.cm-lp-callout-icon": { cursor: "pointer" },
})]

export const insertCallout: Command = view => {
  const { state } = view
  if (state.readOnly || view.composing) return false
  const { from, to } = state.selection.main
  const start = state.doc.lineAt(from).from
  const text = state.doc.sliceString(start, state.doc.lineAt(to).to)
  const insert = "> [!note]\n" + text.split("\n").map(line => "> " + line).join("\n")
  view.dispatch({ changes: { from: start, to: start + text.length, insert: Text.of(insert.split("\n")) },
    selection: { anchor: start + insert.length }, userEvent: "input.callout", scrollIntoView: true })
  return true
}
