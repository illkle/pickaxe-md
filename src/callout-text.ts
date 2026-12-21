import { syntaxTree } from "@codemirror/language"
import type { EditorState, Range, Text } from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { NodeWeakMap, type SyntaxNode } from "@lezer/common"
import { inlineHTML, inlineImage, type InlineImage } from "./inline-editor.js"
import { activateLink, dragTargets } from "./markers.js"
import { nativeSelection } from "./dom-selection.js"
import { calloutDefinitions, lastBodyLine } from "./callout-parser.js"
import { renderText, type TextReferences } from "./rendered-text.js"

interface Note {
  body: string
  number: number
  uses: number
  inline?: boolean
}

export interface CalloutReferences {
  limit: number
  lastBody: number
  end: number
  urls: Map<string, string>
  labels: Map<number, string>
  notes: Note[]
  definitions: Set<number>
  image?: InlineImage
}

const documents = new NodeWeakMap<{
  extended?: Text, from: number, line: number, html: unknown, draggable: unknown, refs: CalloutReferences
}>()
const prefix = /^(?:[ \t]*> ?)+/

// One rendered block owns all its references, even when the title or a
// nested callout is collapsed. Number by source order, independent of when
// CodeMirror happens to mount each inline widget.
export function references(state: EditorState, outer: SyntaxNode, end: number) {
  const { doc } = state
  const start = doc.lineAt(outer.from).number, last = doc.lineAt(end).number
  const cached = documents.get(outer), html = state.facet(inlineHTML), draggable = state.facet(dragTargets)
  const image = state.facet(inlineImage)[0]
  const extended = end > outer.to ? doc : undefined
  // Focus changes must not remount a pressed link. Reuse an unchanged
  // subtree only while both its source offsets and rendering policy agree.
  if (cached?.from === outer.from && cached.line === start && cached.refs.end === end && cached.extended === extended &&
      cached.html === html && cached.draggable === draggable && cached.refs.image === image) return cached.refs
  const lastBody = lastBodyLine(doc, start, last)
  const { urls, footnotes, literal } = calloutDefinitions(state, outer, start, lastBody, last)
  const result: CalloutReferences = { limit: end, end, lastBody, urls, labels: new Map(), notes: [], definitions: new Set(), image }
  documents.set(outer, { extended, from: outer.from, line: start, html, draggable, refs: result })
  const named = new Map<string, Note>()
  const uses: { pos: number, name?: string, body?: string }[] = []
  for (const n of footnotes) {
    const match = /^\s*\[\^([^\]\s]*)\]:[ \t]*(.*)/.exec(doc.line(n).text.replace(prefix, ""))
    if (!match) continue
    result.definitions.add(n)
    let body = match[2]
    for (let i = n + 1; i <= last; i++) {
      const raw = doc.line(i).text
      if (n > lastBody && !prefix.test(doc.line(n).text) && prefix.test(raw)) break
      const continuation = raw.replace(prefix, "")
      if (!continuation.trim() || /^(?:\[\S+\]:|#{1,6}\s|[-*+]\s|\d+[.)]\s|\[!)/.test(continuation)) break
      result.definitions.add(i)
      body += "\n" + continuation.replace(/^(?: {4}|\t)/, "")
    }
    named.set(match[1].toLowerCase(), { body, number: 0, uses: 0 })
  }
  syntaxTree(state).iterate({ from: outer.from, to: end, enter({ name, from, to }) {
    if (from >= end || /^(CodeBlock|FencedCode|InlineCode|InlineComment|BlockComment|HTMLBlock)$/.test(name)) return false
    if (name === "LinkReference") return false
    if (name !== "InlineNote" && name !== "NoteRef") return
    const line = doc.lineAt(from).number
    if (literal.has(line) || result.definitions.has(line)) return false
    if (name === "InlineNote") uses.push({ pos: from, body: doc.sliceString(from + 2, to - 1) })
    else uses.push({ pos: from, name: doc.sliceString(from + 2, to - 1).toLowerCase() })
    return false
  } })
  for (const use of uses) {
    const note = use.name ? named.get(use.name) : { body: use.body!, number: 0, uses: 0, inline: true }
    if (!note) continue
    if (!note.number) note.number = result.notes.push(note)
    result.labels.set(use.pos, String(note.number) + (note.uses ? "-" + note.uses : ""))
    note.uses++
  }
  // A block widget at the document offset of the closing line is a
  // sibling of all wrappers, including the innermost ordinary quote.
  if (result.notes.length) result.limit--
  return result
}

function jump(doc: Document, outer: number, number: string, back: boolean) {
  const link = doc.createElement("a")
  link.tabIndex = 0
  link.setAttribute("role", "link")
  link.className = back ? "cm-lp-note-back" : "cm-lp-callout-note"
  link.dataset.lpNoteId = outer + "-" + number
  link.textContent = back ? "↩︎" : "[" + number + "]"
  if (back) link.setAttribute("aria-label", "Back to reference " + number)
  link.onclick = event => {
    event.preventDefault()
    const target = back ? ".cm-lp-callout-note" : ".cm-lp-note-back"
    const destination = outer + "-" + (back ? number : number.split("-")[0])
    link.closest(".cm-content")?.querySelector(target + '[data-lp-note-id="' + destination + '"]')
      ?.scrollIntoView({ block: "nearest" })
    link.closest(".cm-lp-callout-title")?.querySelector<HTMLButtonElement>("button.cm-lp-callout-icon")?.click()
  }
  link.onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); link.click() }
  }
  return link
}

const requests = new WeakMap<HTMLElement, AbortController>()

function paint(view: EditorView, element: HTMLElement, raw: string, refs: TextReferences, root = element) {
  const { state } = view, image = state.facet(inlineImage)[0]
  renderText(element, raw, state.facet(inlineHTML)[0], {
    mode: "callout", draggable: state.facet(dragTargets),
    renderImage: image && ((node, source) => {
      let controller = requests.get(root)
      if (!controller) requests.set(root, controller = new AbortController())
      const box = element.ownerDocument.createElement("span")
      const asset = image(view, node, source, controller.signal)
      if (asset) {
        box.className = "cm-lp-image"
        box.append(asset)
      } else box.textContent = source
      return box
    }),
  }, refs)
  for (const link of Array.from(element.querySelectorAll<HTMLElement>("[data-lp-target],[data-lp-url],[data-lp-tag]"))) {
    link.tabIndex = 0
    link.setAttribute("role", "link")
    link.onkeydown = event => {
      if (event.key === "Enter") { event.preventDefault(); link.click() }
    }
  }
  const open = (event: MouseEvent) => {
    if (event.button > 1 || !nativeSelection(element)?.isCollapsed) return
    activateLink(view, event)
  }
  element.onclick = open
  element.onauxclick = open
}

export class CalloutNotes extends WidgetType {
  constructor(readonly from: number, readonly to: number, readonly refs: CalloutReferences) { super() }
  eq(other: CalloutNotes) { return this.from === other.from && this.to === other.to && this.refs === other.refs }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument, section = doc.createElement("section")
    section.className = "cm-lp-callout-notes"
    section.dataset.from = String(this.from)
    section.dataset.to = String(this.to)
    section.setAttribute("aria-label", "Callout footnotes")
    const list = doc.createElement("ol")
    for (const note of this.refs.notes) {
      const item = doc.createElement("li"), body = note.inline ? item : doc.createElement("p")
      paint(view, body, note.body, { urls: this.refs.urls, note: () => undefined }, section)
      for (let i = 0; i < note.uses; i++)
        body.append(jump(doc, this.from, String(note.number) + (i ? "-" + i : ""), true))
      if (body !== item) item.append(body)
      list.append(item)
    }
    section.append(doc.createElement("hr"), list)
    return section
  }
  destroy(dom: HTMLElement) { requests.get(dom)?.abort() }
  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
}

class Passage extends WidgetType {
  constructor(readonly from: number, readonly raw: string, readonly outer: number, readonly refs: CalloutReferences,
    readonly style: string) { super() }
  get lineBreaks() { return this.raw.split("\n").length - 1 }
  eq(other: Passage) {
    return this.from === other.from && this.outer === other.outer && this.raw === other.raw &&
      this.refs === other.refs && this.style === other.style
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument, span = doc.createElement("span")
    span.className = "cm-lp-callout-text" + (this.style ? " " + this.style : "")
    // A soft line break removes an outer quote prefix. Map subsequent
    // references by their distance from each physical line end.
    let start = 0, row = view.state.doc.lineAt(this.from), end = this.raw.indexOf("\n")
    paint(view, span, this.raw, {
      urls: this.refs.urls,
      note: (_label, _inline, at) => {
        while (end >= 0 && end < at) {
          start = end + 1
          end = this.raw.indexOf("\n", start)
          row = view.state.doc.line(row.number + 1)
        }
        const pos = start ? row.to - ((end < 0 ? this.raw.length : end) - at) : this.from + at
        const number = this.refs.labels.get(pos)
        if (!number) return
        const sup = doc.createElement("sup")
        sup.append(jump(doc, this.outer, number, false))
        return sup
      },
    })
    // CM already supplies the terminal line break for an inline widget.
    if (span.lastElementChild?.tagName === "BR") {
      while (span.lastChild?.nodeType === 3 && !span.lastChild.textContent?.trim()) span.lastChild.remove()
      if (span.lastChild === span.lastElementChild) span.lastChild.remove()
    }
    return span
  }
  destroy(dom: HTMLElement) { requests.get(dom)?.abort() }
  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
}

export function passage(ranges: Range<Decoration>[], refs: CalloutReferences, outer: number,
  from: number, to: number, raw: string, style = "") {
  // Plain text remains a native selectable CM line. Keep image markup
  // in the editing grammar when the host has no image provider.
  if (!raw || !/\n[ \t]*\d{1,9}[.)]\s|[*_~=`\\&<\[\]#^%@:]|\S[ \t]{2}/.test(raw) || !refs.image && raw.includes("![")) return false
  raw = raw.replace(/\n[ \t]*\^[\w-]+[ \t]*$/, "")
  ranges.push(Decoration.replace({ widget: new Passage(from, raw, outer, refs, style),
    previewSource: { from: outer, to: refs.end } }).range(from, to))
  return true
}
