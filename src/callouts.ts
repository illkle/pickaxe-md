import { nativeSelection } from "./dom-selection.js"
import { literalRanges, previewRanges } from "./index.js"
import { outlineIcon } from "./icon.js"
import { CalloutNotes, passage, references } from "./callout-text.js"
import { EditorSelection, EditorState, Text, StateEffect, StateField, type ChangeSpec } from "@codemirror/state"
import { BlockWrapper, Decoration, EditorView, ViewPlugin, WidgetType, type Command } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"
import { syntaxTree } from "@codemirror/language"
import { quoteLine } from "./quote-context.js"
import { extendNestedSelection, previewBlocks } from "./preview-blocks.js"
import { containers, containerSource } from "./static-block.js"
import { calloutBody, calloutBodyTheme } from "./callout-body.js"
import { calloutIcon, calloutMenu } from "./callout-menu.js"

// Paths use the same 24-unit view box so title metrics do not depend on symbol fonts.
const kinds: Record<string, [string, string]> = {
  note: ["M4 16 17 3l4 4L8 20l-5 1z M14 6l4 4", "light-dark(#086ddd,#027aff)"],
  abstract: ["M8 4H5v17h14V4h-3 M8 2h8v4H8z M8 11h.2M12 11h4M8 16h.2M12 16h4", "light-dark(#00bfbc,#53dfdd)"],
  info: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M12 11v5M12 7v.2", "light-dark(#086ddd,#027aff)"],
  todo: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M8 12l3 3 5-6", "light-dark(#086ddd,#027aff)"],
  tip: ["M12 2c1 6-4 7-2 12-3-1-3-3-3-5-7 9 2 15 9 12 7-3 4-11-4-19Z M12 18c2-1 3-3 2-5", "light-dark(#00bfbc,#53dfdd)"],
  success: ["M3 12l6 6L21 5", "light-dark(#08b94e,#44cf6e)"],
  question: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M9 9a3 3 0 1 1 4 3l-1 2M12 17v.2", "light-dark(#ec7500,#e9973f)"],
  warning: ["M10.3 4a2 2 0 0 1 3.4 0L22 18a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18Z M12 9v5M12 17v.2", "light-dark(#ec7500,#e9973f)"],
  failure: ["M5 5l14 14M19 5 5 19", "light-dark(#e93147,#fb464c)"],
  danger: ["M14 2 4 14h7l-1 8 10-12h-7z", "light-dark(#e93147,#fb464c)"],
  bug: ["M7 12a5 5 0 0 1 10 0v4a5 5 0 0 1-10 0zM9 8 7 4M15 8l2-4M3 14h4M17 14h4M4 8l3 3M17 11l3-3M4 20l3-3M17 17l3 3", "light-dark(#e93147,#fb464c)"],
  example: ["M4 6h1M4 12h1M4 18h1M9 6h11M9 12h11M9 18h11", "light-dark(#7852ee,#a882ff)"],
  quote: ["M3 5h7v8l-5 6H3l3-6H3z M14 5h7v8l-5 6h-2l3-6h-3z", "#9e9e9e"],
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

// A disclosure can replace its whole wrapper. Keep the browser's
// text caret in the title so Shift-click still extends from that glyph.
function titleCaret(title: Element) {
  const caret = nativeSelection(title), anchor = caret?.anchorNode
  if (!anchor || !caret.isCollapsed || !title.contains(anchor)) return
  // At the first glyph the browser may report a child index on the
  // line itself instead of an offset inside the first text node.
  const before = title.ownerDocument.createRange()
  before.selectNodeContents(title)
  before.setEnd(anchor, caret.anchorOffset)
  let offset = before.toString().length
  return (next: Element) => {
    const nodes = next.ownerDocument.createTreeWalker(next, 4 /* SHOW_TEXT */)
    while (nodes.nextNode()) {
      const length = (nodes.currentNode as CharacterData).length
      if (offset <= length && length) return nativeSelection(next)?.collapse(nodes.currentNode, offset)
      offset -= length
    }
  }
}

class Title extends WidgetType {
  constructor(readonly label: string, readonly icon: string, readonly open: boolean | undefined) { super() }
  eq(other: Title) { return this.label === other.label && this.icon === other.icon && this.open === other.open }
  toDOM(view: EditorView) {
    const dom = view.dom.ownerDocument.createElement(this.open == null ? "span" : "button")
    dom.className = "cm-lp-callout-icon"
    dom.append(calloutIcon(dom.ownerDocument, this.icon), this.label)
    if (this.open != null) {
      dom.setAttribute("type", "button")
      dom.setAttribute("aria-expanded", String(this.open))
      dom.setAttribute("aria-label", "Toggle callout")
      dom.onclick = () => {
        const pos = view.posAtDOM(dom)
        const box = outerBox(dom)
        const active = view.root.activeElement
        const focused = box?.contains(active)
        const title = dom.closest(".cm-lp-callout-title")
        const restore = title && focused && titleCaret(title)
        const index = box && (active === dom || restore) ? Array.from(box.querySelectorAll("button.cm-lp-callout-icon")).indexOf(dom) : -1
        view.dispatch({ effects: toggle.of({ pos, open: !this.open }) })
        // Changing the wrapper's extent can recreate the whole box.
        // Keep focus on the disclosure (or the title's note link).
        if (box && focused && (!active?.isConnected || restore)) {
          const next = view.contentDOM.querySelector<HTMLElement>(':is(.cm-lp-callout-box,.cm-lp-callout-group)[data-from="' + box.dataset.from + '"]')
          const id = active?.getAttribute("data-lp-note-id")
          const button = next?.querySelectorAll<HTMLButtonElement>("button.cm-lp-callout-icon")[index]
          if (!active?.isConnected) {
            const target = id ? next?.querySelector<HTMLElement>('[data-lp-note-id="' + id + '"]')
              : active === dom ? button : next
            const focus = target ?? next
            focus?.focus({ preventScroll: true })
          }
          const nextTitle = button?.closest(".cm-lp-callout-title")
          if (restore && nextTitle) restore(nextTitle)
        }
      }
    }
    return dom
  }
  ignoreEvent(event: Event) { return this.open != null && event.type !== "contextmenu" }
}

class TitleEnd extends WidgetType {
  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
  constructor(readonly from: number, readonly to: number, readonly outer: boolean, readonly open?: boolean) { super() }
  eq(other: TitleEnd) { return this.from === other.from && this.to === other.to && this.outer === other.outer && this.open === other.open }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const end = doc.createElement("span")
    if (this.open != null) {
      end.className = "cm-lp-callout-arrow" + (this.open ? " cm-lp-open" : "")
      end.onclick = () => end.closest(".cm-lp-callout-title")?.querySelector<HTMLButtonElement>(".cm-lp-callout-icon")?.click()
    }
    if (!this.outer) return end
    const edit = doc.createElement("button")
    edit.type = "button"
    edit.className = "cm-lp-callout-edit"
    edit.setAttribute("aria-label", "Edit callout")
    edit.append(outlineIcon(doc, "M4.5 4 1 8l3.5 4M11.5 4 15 8l-3.5 4M9.5 2 6.5 14"))
    edit.onclick = event => {
      event.stopPropagation()
      view.dispatch({ selection: { anchor: this.to, head: this.from }, scrollIntoView: true })
      view.focus()
    }
    end.append(edit)
    return end
  }
}

function header(from: number, state: EditorState) {
  const line = state.doc.lineAt(from)
  const match = /^> ?\[!([^\]\n]+)\]([+-]?)(?:[ \t]+|$)/.exec(line.text.slice(from - line.from))
  if (!match) return
  const start = from + match[0].indexOf("[")
  const end = from + match[0].length
  const [name, ...meta] = match[1].split("|")
  const type = name.trim().toLowerCase().replace(/\s+/g, "-")
  const [icon, color] = Object.hasOwn(kinds, type) ? kinds[type] : kinds.note
  const label = end === line.to ? (type.charAt(0).toUpperCase() + type.slice(1)).replace(/-/g, " ") : ""
  const open = match[2] ? state.field(expanded).get(start) ?? (match[2] === "+") : undefined
  return { line, start, end, icon, color, label, open, type, metadata: meta.join("|") }
}

// The quoted range can end before the Lezer block (a line consumed
// entirely by HTML) or after it (lazy text after a heading or fence).
const extents = new WeakMap<Tree, Map<number, number>>()
function calloutEnd(state: EditorState, start: number) {
  const { doc } = state, tree = syntaxTree(state)
  let ends = extents.get(tree)
  if (!ends) extents.set(tree, ends = new Map())
  const known = ends.get(start)
  if (known != null) return known
  let row = doc.lineAt(start)
  while (row.number < doc.lines && row.to < tree.length) {
    const next = doc.line(row.number + 1)
    const quote = quoteLine(doc, tree, next)
    if (!quote.depth || quote.start !== start) {
      // The leading spaces of an indented fence still belong to this
      // block. Editing the callout includes the entire opening line.
      if (/^ {1,3}(?:`{3,}|~{3,})/.test(next.text) && quoteLine(doc, tree, row).next) row = next
      break
    }
    row = next
  }
  ends.set(start, row.to)
  return row.to
}

const display = previewBlocks("Blockquote", (outer, state, ranges, wrappers, addBoundary) => {
  // A marker inside a plain quote or on the same line as a bullet stays
  // literal. The outer box owns the entire indentation and all children.
  const line = state.doc.lineAt(outer.from), from = line.from
  if (state.doc.sliceString(from, outer.from).trim()) return
  const title = header(outer.from, state)
  if (!title || quoteLine(state.doc, syntaxTree(state), line).start !== outer.from) return
  const end = calloutEnd(state, outer.from)
  if (end !== outer.to) addBoundary(end)
  if (previewRanges(state).some(r => r.from <= end && r.to >= from)) {
    syntaxTree(state).iterate({ from, to: end, enter(ref) {
      if (ref.from > end) return false
      if (ref.name !== "Blockquote") return
      const info = header(ref.from, state)
      if (info) ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(info.start, info.end))
    } })
    return
  }

  const refs = references(state, outer, end)
  const last = state.doc.lineAt(end).number
  const group = !!refs.notes.length || refs.lastBody < last
  // Descend through the parsed body of the rendered quote. The editor's
  // original tree can split a child in two when a list indent changes.
  function render(node: SyntaxNode, pos: number, to: number, depth: number, info = header(pos, state)): boolean {
    if (!info) return false
    const { line, start, end, color, icon, label } = info
    const root = pos === outer.from
    let { open } = info
    const final = state.doc.lineAt(to).number
    if (open != null) {
      const empty = new RegExp("^(?:[ \\t]*> ?){0," + depth + "}[ \\t]*$")
      let n = line.number + 1
      while (n <= final && empty.test(state.doc.line(n).text)) n++
      if (n > final) open = undefined
    }
    const hidden = open === false
    const last = hidden ? line.number : final
    const prefix = new RegExp("^((?:[ \\t]*> ?){" + (depth - 1) + "})[ \\t]*> ?")
    for (let i = line.number; i <= last; i++) {
      const row = state.doc.line(i)
      const mark = prefix.exec(row.text)
      if (mark) ranges.push(Decoration.replace({}).range(row.from + mark[1].length, row.from + mark[0].length))
    }
    if (end < line.to) {
      const raw = state.doc.sliceString(end, line.to).trimEnd()
      passage(ranges, refs, from, end, end + raw.length, raw)
      if (end + raw.length < line.to) ranges.push(Decoration.replace({}).range(end + raw.length, line.to))
    }
    const body = calloutBody(node, state, line.number, last, depth, ranges, wrappers, refs, from, render)
    wrappers.push(BlockWrapper.create({ tagName: "div", rank: 100 - depth, attributes: {
      class: "cm-lp-callout-box cm-lp-reading" + body, style: "--lp-tint:" + color,
      "data-callout": info.type, "data-callout-metadata": info.metadata,
      ...(root ? { contenteditable: "false", ...(!group && { tabindex: "-1" }),
        "data-from": String(from), "data-to": String(refs.end) } : {}),
    } }).range(line.from, Math.min(hidden ? line.to : to, refs.limit)))
    ranges.push(Decoration.line({ class: "cm-lp-callout-title" }).range(line.from))
    ranges.push(Decoration.replace({ widget: new Title(label, icon, open) }).range(start, end),
      Decoration.widget({ widget: new TitleEnd(from, refs.end, root, open), side: -1 }).range(line.to))
    if (hidden && line.to < to) ranges.push(Decoration.replace({ renderedLine: true,
      previewSource: { from, to: refs.end } }).range(line.to, to))
    return true
  }
  if (refs.lastBody >= line.number) render(outer, outer.from, state.doc.line(refs.lastBody).to, 1, title)
  if (refs.lastBody < last) {
    // The editor treats these blocks as one unit. Reading Markdown
    // places them after the tinted box, even when it is collapsed.
    const edit = refs.lastBody < line.number ? new TitleEnd(from, refs.end, true) : undefined
    const rest = calloutBody(outer, state, refs.lastBody, last, 0, ranges, wrappers, refs, from, render, edit)
    wrappers.push(BlockWrapper.create({ tagName: "div", rank: 99.9, attributes: {
      class: "cm-lp-callout-tail cm-lp-reading" + rest,
    } }).range(state.doc.line(refs.lastBody + 1).from, refs.limit))
  }
  if (group) {
    // All siblings share a single focusable, non-editable ancestor.
    // Otherwise Chrome can drop a native selection between them.
    wrappers.push(BlockWrapper.create({ tagName: "div", rank: 100, attributes: {
      class: "cm-lp-callout-group", contenteditable: "false", tabindex: "-1",
      "data-from": String(from), "data-to": String(end),
    } }).range(from, end))
    if (refs.notes.length) ranges.push(Decoration.widget({ widget: new CalloutNotes(from, end, refs), block: true, side: 1 }).range(end))
  }
}, { selection: "lineStart", changed: tr => tr.startState.field(expanded) !== tr.state.field(expanded) })

// A drag starting in a rendered callout belongs to the browser. A drag
// coming from the editor treats the whole box as a single block, with
// its top and bottom halves corresponding to the two Markdown boundaries.
function outerBox(target: Element) {
  return target.closest<HTMLElement>(".cm-lp-callout-group") ?? target.closest<HTMLElement>(".cm-lp-callout-box[data-from]")
}
const interactive = "button,a,input,select,summary,[data-lp-target],[data-lp-url],[data-lp-tag],.cm-lp-callout-note,.cm-lp-callout-arrow"
const edges = new WeakMap<EditorState, number>()
const blockEdges = EditorState.transactionFilter.of(tr => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select.pointer")) return tr
  const head = edges.get(tr.startState)
  if (head == null) return tr
  const { main } = tr.newSelection
  return [tr, { selection: tr.newSelection.replaceRange(EditorSelection.range(main.anchor, head)) }]
})

const gestures = ViewPlugin.fromClass(class {
  readonly controller: AbortController
  private pending?: number
  constructor(readonly view: EditorView) {
    const doc = view.dom.ownerDocument, win = doc.defaultView!
    this.controller = new win.AbortController()
    const options = { capture: true, signal: this.controller.signal }
    const cancel = () => win.clearTimeout(this.pending)
    doc.addEventListener("mousedown", cancel, options)
    doc.addEventListener("keydown", cancel, options)
    win.addEventListener("blur", cancel, { signal: this.controller.signal })
    // A block wrapper contains real CM lines. Unlike a widget, it does
    // not opt out of CM keyboard and clipboard handlers automatically.
    // Keep native text selection and controls usable inside the box,
    // without modifying the unrelated Markdown selection behind it.
    const isolate = (event: Event) => event.stopPropagation()
    for (const type of ["keydown", "keypress", "keyup", "beforeinput", "input", "copy", "cut", "paste",
      "compositionstart", "compositionupdate", "compositionend"]) {
      view.contentDOM.addEventListener(type, event => {
        const box = outerBox(event.target as Element)
        if (box) box.addEventListener(type, isolate, { once: true, signal: this.controller.signal })
      }, options)
    }
    view.contentDOM.addEventListener("mousedown", event => {
      edges.delete(view.state)
      if (event.button > 1 || view.composing) return
      const target = event.target as Element
      const box = outerBox(target)
      if (!box) return
      if (target.closest(interactive)) {
        if (event.shiftKey) {
          const control = target.closest<HTMLElement>('[role="link"],.cm-lp-callout-text button,.cm-lp-html button,summary')
          if (control) {
            event.preventDefault()
            control.focus({ preventScroll: true })
          }
          event.stopPropagation()
        }
        return
      }
      if (event.button === 1) { event.stopPropagation(); return }
      if (event.shiftKey && !box.contains(nativeSelection(box)?.anchorNode ?? null) && !extendNestedSelection(view, event)) {
        const { anchor } = view.state.selection.main
        const from = Number(box.dataset.from)
        if (anchor < from) {
          view.dispatch({ selection: { anchor, head: from }, userEvent: "select.pointer" })
          event.preventDefault()
        }
      }
      event.stopPropagation()
    }, options)
    view.contentDOM.addEventListener("mousemove", event => {
      if (!(event.buttons & 1) || !view.hasFocus) return
      const box = outerBox(event.target as Element)
      if (!box) { edges.delete(view.state); return }
      const rect = box.getBoundingClientRect()
      edges.set(view.state, Number(event.clientY < rect.top + rect.height / 2 ? box.dataset.from : box.dataset.to))
    }, options)
    view.contentDOM.addEventListener("click", event => {
      if (event.button || event.shiftKey || event.ctrlKey || event.defaultPrevented) return
      const target = event.target as Element
      if (target.closest(interactive)) return
      const box = outerBox(target)
      if (!box || view.composing || !nativeSelection(box)?.isCollapsed) return
      const toggle = target.closest(".cm-lp-callout-title")?.querySelector<HTMLButtonElement>("button.cm-lp-callout-icon")
      if (toggle) { toggle.click(); return }
      if (event.detail > 1) return
      const before = view.state.doc
      this.pending = win.setTimeout(() => {
        if (!box.isConnected || view.state.doc !== before || view.composing || !nativeSelection(box)?.isCollapsed) return
        view.dispatch({ selection: { anchor: Number(box.dataset.to), head: Number(box.dataset.from) }, scrollIntoView: true })
        view.focus()
      }, 150)
    }, options)
  }
  destroy() {
    this.controller.abort()
    this.view.dom.ownerDocument.defaultView?.clearTimeout(this.pending)
  }
})

export const callouts = [expanded, display, containers.from(display, value => value.wrappers),
  containerSource.of((state, node) => {
    const { start } = quoteLine(state.doc, syntaxTree(state), state.doc.lineAt(node.from))
    return start >= 0 && !!header(start, state) && node.from <= calloutEnd(state, start)
  }),
  literalRanges.from(display, value => value.decorations.update({ filter: (_from, _to, mark) => !!mark.spec.previewSource })),
  gestures, blockEdges, calloutBodyTheme, calloutMenu(kinds), EditorView.baseTheme({
  ".cm-content > :is(.cm-lp-callout-box,.cm-lp-callout-group)": { marginInline: "6px 2px", outline: "none" },
  ".cm-content > :is(.cm-lp-callout-box,.cm-lp-callout-group):hover": { outline: "1px solid var(--cm-lp-border,#8885)" },
  ".cm-lp-callout-standalone": { position: "relative" },
  ".cm-lp-callout-standalone pre button": { insetInlineEnd: "2.75em" },
  ".cm-lp-callout-box": {
    position: "relative", paddingInline: "1.5em .75em", borderRadius: "4px",
    backgroundColor: "color-mix(in srgb, var(--lp-tint) 10%, transparent)",
  },
  ".cm-lp-reading > .cm-line.cm-lp-quote-row:not(.cm-lp-quote-editing)": { paddingInline: "0", textIndent: "0" },
  ".cm-lp-reading .cm-lp-quote-row::after": { display: "none" },
  ".cm-lp-callout-box > .cm-line.cm-lp-callout-title": { fontWeight: "600", color: "var(--lp-tint)", paddingBlock: ".75em", lineHeight: "1.3" },
  ".cm-lp-callout-icon": { color: "inherit", background: "none", border: "none", font: "inherit", padding: "0" },
  ".cm-lp-callout-icon svg": { width: "1em", height: "1em", verticalAlign: "-.14em", marginInlineEnd: ".25em",
    fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round" },
  ".cm-lp-callout-arrow::before": { content: "''", display: "inline-block", width: "5px", height: "5px",
    marginInlineStart: ".5em", verticalAlign: ".12em", border: "solid currentColor", borderWidth: "0 1.5px 1.5px 0", transform: "rotate(-45deg)" },
  ".cm-lp-callout-arrow.cm-lp-open::before": { transform: "translateY(-1px) rotate(45deg)" },
  ".cm-lp-callout-title:has(button.cm-lp-callout-icon), button.cm-lp-callout-icon": { cursor: "pointer" },
  ".cm-lp-callout-edit": { position: "absolute", insetInlineEnd: ".4em", insetBlockStart: ".4em",
    display: "grid", placeItems: "center", width: "24px", height: "24px", padding: "0",
    userSelect: "none", background: "transparent", color: "var(--cm-lp-muted,#888)", cursor: "pointer", border: 0, opacity: "0" },
  ".cm-lp-callout-edit svg": { width: "16px", height: "16px" },
  ".cm-lp-callout-group:hover .cm-lp-callout-edit, .cm-lp-callout-box:hover .cm-lp-callout-edit, .cm-lp-callout-edit:focus": { opacity: "1" },
})]

export const insertCallout: Command = view => {
  const { state } = view
  if (state.readOnly || view.composing) return false
  const { from, to } = state.selection.main
  const first = state.doc.lineAt(from), last = state.doc.lineAt(to)
  const changes: ChangeSpec[] = []
  let typeAt: number
  if (from === to && !state.doc.sliceString(first.from, from).trim()) {
    changes.push({ from, insert: Text.of(["", "> [!NOTE] Title", "> Contents", ""]) })
    typeAt = from + 5
  } else {
    const separate = first.number > 1 && state.doc.line(first.number - 1).length > 0
    const header = Text.of([...(separate ? [""] : []), "> [!NOTE]", "> "])
    changes.push({ from: first.from, insert: header })
    for (let i = first.number + 1; i <= last.number; i++)
      changes.push({ from: state.doc.line(i).from, insert: "> " })
    if (last.number < state.doc.lines && state.doc.line(last.number + 1).length)
      changes.push({ from: last.to, insert: Text.of(["", ""]) })
    typeAt = first.from + (separate ? 5 : 4)
  }
  view.dispatch({ changes, selection: { anchor: typeAt, head: typeAt + 4 },
    userEvent: "input.callout", scrollIntoView: true })
  return true
}
