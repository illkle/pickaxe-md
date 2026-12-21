import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { reference } from "./link-reference.js"
import { externalDestination, linkOpeners } from "./markers.js"
import type { MenuItem } from "./menu.js"

/** The target is independent of the current selection. Offsets refer to
 * the editable destination, tag name, reference ID or footnote marker. */
export interface TextMenuTarget {
  readonly kind: "internal" | "external" | "tag" | "reference" | "footnote"
  readonly from: number
  readonly to: number
  readonly value: string
  /** Resolved destination of an external link or reference. */
  readonly url?: string
}

export const targetLabels = {
  openLink: "Open link", editLink: "Edit link", editTag: "Edit tag", copyUrl: "Copy URL",
  deleteFootnote: "Delete footnote and reference",
}
export type TargetCommand = keyof typeof targetLabels
export function isTargetCommand(id: string): id is TargetCommand { return Object.hasOwn(targetLabels, id) }

export function nodeTarget(state: EditorState, node: SyntaxNode, read: (from: number, to: number) => string,
  offset = 0): TextMenuTarget | null {
  const { name, from, to } = node
  if (name === "Hashtag") return { kind: "tag", from: from + 1 - offset, to: to - offset, value: read(from + 1, to) }
  if (name === "NoteRef") return { kind: "footnote", from: from - offset, to: to - offset, value: read(from + 2, to - 1) }
  if (name === "WikiLink" || name === "ImageEmbed" || name === "CellLink") {
    const start = from + (read(from, from + 1) === "!" ? 3 : 2)
    if (start >= to - 2) return null
    return { kind: "internal", from: start - offset, to: to - 2 - offset, value: read(start, to - 2).split("|")[0] }
  }
  const inline = name === "Link" || name === "Image"
  if (name !== "URL" && !inline && name !== "Autolink") return null
  const url = name === "URL" ? node : node.getChild("URL")
  if (!url) {
    const label = node.getChild("LinkLabel")
    if (!label) return null
    const id = read(label.from + 1, label.to - 1) || read(from + 1, label.from - 1)
    const raw = reference(state, id)
    return { kind: "reference", value: id, from: label.from + 1 - offset, to: label.to - 1 - offset,
      url: raw ? externalDestination(raw, "link") ?? undefined : undefined }
  }
  const raw = read(url.from, url.to)
  const external = externalDestination(raw, inline ? "link" : node.parent?.name === "LinkReference" ? "definition" : "auto")
  const trim = !inline && raw.startsWith("<") && raw.endsWith(">") ? 1 : 0
  const start = url.from + trim - offset
  const end = (inline ? to - 1 : url.to - trim) - offset
  if (external) return { kind: "external", from: start, to: end, value: external, url: external }
  const dest = raw.replace(/^<|>$/g, "")
  if (!inline || /^(?:[\w+.-]+:|\/\/)/.test(dest)) return null
  try { return { kind: "internal", from: start, to: end, value: decodeURIComponent(dest) } }
  catch { return null }
}

export function textTarget(state: EditorState, pos: number) {
  const tree = syntaxTree(state)
  const read = (a: number, b: number) => state.doc.sliceString(a, b)
  for (let node: SyntaxNode | null = tree.resolveInner(pos, pos === state.doc.lineAt(pos).from ? 1 : -1); node; node = node.parent) {
    if (node.name === "Image" && pos <= node.from + 1) continue
    if (node.name === "URL" && ["Link", "Autolink", "Image"].includes(node.parent?.name ?? "")) continue
    const target = nodeTarget(state, node, read)
    if (target) return target
  }
  return null
}

function opener(view: EditorView, target: TextMenuTarget) {
  if (target.kind !== "internal" && !target.url) return
  const kind = target.kind === "internal" ? "internal" : "external"
  for (const resolve of view.state.facet(linkOpeners)) {
    const open = resolve(view, kind, target.url ?? target.value)
    if (open) return open
  }
}

function definition(state: EditorState, id: string) {
  let found: SyntaxNode | undefined, count = 0
  syntaxTree(state).iterate({ enter(n) {
    if (n.name !== "NoteLabel" && n.name !== "NoteRef") return
    if (state.sliceDoc(n.from + 2, n.to).split("]")[0].toLowerCase() !== id.toLowerCase()) return
    if (n.name === "NoteRef") count++
    else found ??= n.node.parent ?? undefined
  } })
  // A shared definition belongs to other references too.
  return count === 1 && syntaxTree(state).length === state.doc.length ? found : undefined
}

export function targetMenu(items: MenuItem[], view: EditorView, target: TextMenuTarget | null,
  run: (command: TargetCommand) => void, editable = true, inCell = false) {
  if (!target) return items
  const item = (id: TargetCommand, separatorBefore = false): MenuItem =>
    ({ id, label: targetLabels[id], separatorBefore, run: () => run(id) })
  const menu = items.filter(entry => entry.id !== "format")
  const index = menu.findIndex(entry => entry.id === "paragraph")
  if (editable && index >= 0) {
    if (target.kind === "internal" || target.kind === "external") menu.splice(index, 0, item("editLink"))
    if (target.kind === "tag") menu.splice(index, 0, item("editTag"))
  }
  if (opener(view, target)) {
    if (menu.length) menu[0] = { ...menu[0], separatorBefore: true }
    menu.unshift({ ...item("openLink"), label: target.url ? "Open link in default browser" : "Open link" })
  }
  if (target.url) menu.push(item("copyUrl", true))
  if (!inCell && target.kind === "footnote" && definition(view.state, target.value))
    menu.push(item("deleteFootnote", true))
  return menu
}

export function runTarget(view: EditorView, command: TargetCommand, target: TextMenuTarget | null, event?: MouseEvent) {
  if (!target || view.composing) return false
  if (command === "openLink") {
    const open = opener(view, target)
    if (!open) return false
    open(event ?? new view.dom.ownerDocument.defaultView!.MouseEvent("click"))
  } else if (command === "copyUrl") {
    if (!target.url) return false
    let url = target.url
    try { url = new URL(url).href } catch { /* Copy the original spelling. */ }
    view.dom.ownerDocument.defaultView?.navigator.clipboard?.writeText(url).catch(() => {})
  } else if (command === "deleteFootnote") {
    const note = target.kind === "footnote" && definition(view.state, target.value)
    if (!note || view.state.readOnly) return false
    const ownLine = view.state.doc.lineAt(note.from).from === note.from
    const start = note.from - Number(ownLine && note.from > 0)
    const end = note.to + Number(note.from === 0 && note.to < view.state.doc.length)
    const changes = [{ from: target.from, to: target.to }, { from: start, to: end }]
    view.dispatch({ changes: changes.sort((a,b) => a.from - b.from), userEvent: "delete.footnote", scrollIntoView: true })
  } else {
    if (command === "editTag" ? target.kind !== "tag" : target.kind !== "internal" && target.kind !== "external") return false
    view.focus()
    view.dispatch({ selection: { anchor: target.from, head: target.to }, scrollIntoView: true })
  }
  return true
}
