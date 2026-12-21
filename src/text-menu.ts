import type { EditorView } from "@codemirror/view"
import { palette } from "./colors.js"
import { formatInline, formatLabels, insertLink, isFormat, type FormatCommand } from "./format.js"
import { menuIcon } from "./menu-icons.js"
import type { MenuItem } from "./menu.js"
import { pasteData } from "./paste.js"

export const textLabels = {
  ...formatLabels, link: "Add link", externalLink: "Add external link", copy: "Copy", cut: "Cut",
  paste: "Paste", pastePlain: "Paste as plain text", selectAll: "Select all",
}
export type TextCommand = keyof typeof textLabels

export function isTextCommand(id: string): id is TextCommand { return Object.hasOwn(textLabels, id) }

// Supply the same checked state to both the built-in popup and a host
// menu. Formatting toggles can coexist. Colors and headings are exclusive.
export function menuItems(items: readonly MenuItem[], checked?: ReadonlySet<string>): MenuItem[] {
  return items.map(item => {
    const { id } = item
    const toggle = /^(bold|italic|code|strikethrough|comment)$/.test(id)
    const choice = /^(body|heading[1-6]|highlight[A-Z])/.test(id)
    const mark = checked && (toggle || choice) ? checked.has(id) : item.checked
    return { ...item, checked: mark, checkType: toggle ? "checkbox" : item.checkType,
      icon: item.icon ?? menuIcon(id), children: item.children && menuItems(item.children, checked) }
  })
}

type Item = (id: TextCommand, separator?: boolean) => MenuItem
export function formatMenu(item: Item): MenuItem {
  return { id: "format", label: "Format", children: [
    item("bold"), item("italic"), item("strikethrough"),
    { id: "highlight", label: textLabels.highlight, children: palette.map(({ label, color, symbol }) => ({
      ...item(("highlight" + label) as FormatCommand), swatch: symbol ? color : undefined,
    })) },
    item("code"), item("comment"), item("clearFormatting", true),
  ] }
}

export function textMenu(item: Item, paragraph?: MenuItem[], insert?: MenuItem[], selected = ""): MenuItem[] {
  const disabled = selected.trim().includes("\n")
  return [
    { ...item("link"), disabled }, { ...item("externalLink"), disabled }, formatMenu(item),
    { id: "paragraph", label: "Paragraph", disabled: !paragraph, children: paragraph },
    { id: "insert", label: "Insert", disabled: !insert, children: insert },
    item("cut", true), item("copy"), item("paste"), item("pastePlain"), item("selectAll"),
  ]
}

export function runTextCommand(view: EditorView, command: TextCommand, pasteCells?: (data: DataTransfer) => boolean) {
  const { state } = view
  if (view.composing || state.readOnly && command !== "copy" && command !== "selectAll") return false
  if (isFormat(command)) return formatInline(view, command)
  if (command === "selectAll") {
    view.dispatch({ selection: { anchor: 0, head: state.doc.length }, userEvent: "select" })
  } else if (command === "link" || command === "externalLink") {
    return insertLink(view, command === "link")
  } else {
    const doc = view.dom.ownerDocument, clipboard = doc.defaultView?.navigator.clipboard
    const current = () => view.dom.isConnected && !view.composing && view.state.doc === state.doc &&
      view.state.selection.eq(state.selection) && !view.state.readOnly
    const replace = (value: string) => {
      if (current()) view.dispatch(view.state.replaceSelection(value), {
        userEvent: value ? "input.paste" : "delete.cut", scrollIntoView: true,
      })
    }
    if (command === "copy" || command === "cut") {
      const text = state.selection.ranges.filter(r => !r.empty).map(r => state.sliceDoc(r.from, r.to)).join(state.lineBreak)
      if (text) clipboard?.writeText(text).then(() => { if (command === "cut") replace("") }).catch(() => {})
    } else if (command === "pastePlain") {
      clipboard?.readText().then(value => { if (value) replace(value) }).catch(() => {})
    } else {
      readClipboard(doc).then(data => {
        if (!data || !current() || pasteCells?.(data) || pasteData(view, data)) return
        const value = data.getData("text/plain")
        if (value) replace(value)
      }).catch(() => {})
    }
  }
  return true
}

// Menu paste has no ClipboardEvent. Read only the formats used by the
// existing paste handlers and support browsers with a text-only clipboard.
export async function readClipboard(doc: Document) {
  const win = doc.defaultView!
  const clipboard = win.navigator.clipboard
  if (!clipboard) return
  const data = new win.DataTransfer()
  if (clipboard.read) {
    const [item] = await clipboard.read()
    if (!item) return
    for (const type of item.types) {
      const mime = type.replace(/^web /, "")
      if (!["text/plain", "text/html", "text/markdown", "text/tab-separated-values", "obsidian/table"].includes(mime)) continue
      data.setData(mime, await (await item.getType(type)).text())
    }
  } else {
    data.setData("text/plain", await clipboard.readText())
  }
  return data
}
