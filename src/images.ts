import { Prec, StateEffect, StateField } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, keymap, showTooltip, type Command } from "@codemirror/view"
import { NodeWeakMap, type SyntaxNode } from "@lezer/common"
import { literalRanges, previewSelection, setPreviewMode } from "./index.js"
import { viewerTheme, zoom } from "./image-viewer.js"
import { outlineIcon } from "./icon.js"
import type { CoreFeature } from "./core.js"
import { blockMenus, imageLabels } from "./block-menu.js"
import { linkText, revealLink } from "./markers.js"
import { previewBlocks, revealOnClick } from "./preview-blocks.js"
import { inlineImage, inlineKeys, owner, parentEditor } from "./inline-editor.js"

export type ImageResolver = (path: string, signal: AbortSignal) => string | undefined | Promise<string | undefined>

interface ImageFocus {
  from: number
  to: number
  edit?: { height: number, width: number, gap: number, data: ImageData }
}

const focusImage = StateEffect.define<ImageFocus | null>()
const focus = StateField.define<ImageFocus | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPreviewMode) || effect.is(missingAt) && effect.value.from === value?.from) return null
      if (effect.is(focusImage)) return effect.value
    }
    if (!value) return null
    const from = tr.changes.mapPos(value.from, -1), to = tr.changes.mapPos(value.to, 1)
    if (to <= from) return null
    const { main, ranges } = tr.newSelection
    if (value.edit != null) {
      if (tr.selection && !tr.isUserEvent("select.pointer") && ranges.every(r => r.to < from || r.from > to)) return null
    } else if (ranges.length !== 1 || !main.empty || (main.head !== from && main.head !== to)) return null
    return from === value.from && to === value.to ? value : { ...value, from, to }
  },
})

// Offsets relative to the image keep a widget reusable after edits above it.
// Change only the dimensions, preserving titles, aliases and URL escaping.
const wikiImage = /^!\[\[[^\]\n|]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:\|[^\]\n]+)?\]\]/i

function readImage(node: SyntaxNode, raw: string) {
  if (raw.includes("\n")) return
  const wiki = node.name === "ImageEmbed" || node.name === "CellLink"
  if (wiki && !wikiImage.test(raw)) return
  let path: string, pathAt: number, labelAt: number, labelEnd: number
  if (wiki) {
    pathAt = 3
    labelEnd = raw.length - 2
    const pipe = raw.indexOf("|")
    path = raw.slice(pathAt, pipe < 0 ? labelEnd : pipe)
    labelAt = pipe < 0 ? labelEnd : pipe + 1
  } else {
    const url = node.getChild("URL")
    if (!url) return
    path = raw.slice(url.from - node.from, url.to - node.from).replace(/^<|>$/g, "")
    pathAt = url.from - node.from + Number(raw[url.from - node.from] === "<")
    labelAt = 2
    labelEnd = raw.lastIndexOf("](", pathAt)
    if (labelEnd < labelAt) return
  }
  const label = raw.slice(labelAt, labelEnd)
  const size = /(?:^|(?<!\\)\|)(\d{1,5})(?:x(\d{1,5}))?$/.exec(label)
  const alt = size ? label.slice(0, size.index) : label
  return { raw, wiki, path, pathAt, labelAt, labelEnd, alt, width: Number(size?.[1] ?? 0), height: Number(size?.[2] ?? 0) }
}
type ImageData = NonNullable<ReturnType<typeof readImage>>

// A failed resolution changes the editing model. The link becomes ordinary
// editable text on contact and stays editable until the cursor leaves it.
const missingAt = StateEffect.define<{ from: number, data: ImageData }>()
const missing = StateField.define<ReadonlyMap<number, ImageData>>({
  create: () => new Map(),
  update(value, tr) {
    if (tr.reconfigured || tr.effects.some(e => e.is(setPreviewMode))) return new Map()
    if (!(tr.docChanged && value.size) && !tr.effects.some(e => e.is(missingAt))) return value
    const next = new Map<number, ImageData>()
    for (const [pos, data] of value) {
      const from = tr.changes.mapPos(pos, 1)
      if (tr.newDoc.sliceString(from, from + data.raw.length) === data.raw) next.set(from, data)
    }
    for (const e of tr.effects) if (e.is(missingAt)) next.set(e.value.from, e.value.data)
    return next
  },
})

function missingLabel(doc: Document, path: string) {
  const box = doc.createElement("span")
  box.className = "cm-lp-missing"
  box.textContent = "“" + path + "” could not be found."
  return box
}

class MissingPicture extends WidgetType {
  constructor(readonly data: ImageData, readonly block: boolean, readonly revealed: boolean) { super() }
  eq(other: MissingPicture) {
    return this.data.raw === other.data.raw && this.block === other.block && this.revealed === other.revealed
  }
  toDOM(view: EditorView) {
    const box = missingLabel(view.dom.ownerDocument, this.data.path)
    box.tabIndex = -1
    if (this.block) box.style.marginInline = "6px 2px"
    revealOnClick(view, box, this.data.raw.length, this.revealed)
    return box
  }
}

// Preserve the height of the picture while its source is editable. An
// inline picture shares the text baseline. A standalone one leaves room
// below its line so vertical movement still measures a single text row.
class ImageGap extends WidgetType {
  constructor(readonly data: ImageData, readonly block: boolean, readonly height: number) { super() }
  eq(other: ImageGap) { return this.block === other.block && this.height === other.height }
  get estimatedHeight() { return this.height }
  toDOM(view: EditorView) {
    const gap = view.dom.ownerDocument.createElement(this.block ? "div" : "span")
    gap.className = "cm-lp-image-gap"
    gap.style.height = this.height + "px"
    gap.setAttribute("aria-hidden", "true")
    return gap
  }
}

function caption(img: HTMLImageElement, data: ImageData) {
  img.alt = data.alt || (data.wiki && !data.raw.includes("|") ? data.path : "")
  if (img.alt) img.removeAttribute("aria-label")
  else img.setAttribute("aria-label", data.path)
}

// Static cells and the preview below an edited link have no selection
// or resize controls of their own. Both use the host's abortable resolver.
function asset(view: EditorView, data: ImageData, resolve: ImageResolver, signal: AbortSignal, preview = false) {
  const img = view.dom.ownerDocument.createElement("img")
  if (preview) caption(img, data)
  else {
    img.className = "cm-lp-cell-image"
    img.alt = data.alt || data.path
  }
  img.referrerPolicy = "no-referrer"
  img.draggable = false
  if (data.width) img.width = data.width
  if (data.height) img.height = data.height
  const unavailable = () => {
    if (signal.aborted) return
    if (preview) img.remove()
    else img.replaceWith(missingLabel(img.ownerDocument, data.path))
    view.requestMeasure()
  }
  img.onload = () => {
    if (signal.aborted) return
    if (preview && !data.width && !data.height && img.naturalWidth) img.style.width = img.naturalWidth + "px"
    view.requestMeasure()
  }
  img.onerror = unavailable
  Promise.resolve().then(() => !signal.aborted && resolve(data.path, signal)).then(src => {
    if (signal.aborted) return
    if (src) img.src = src
    else unavailable()
  }).catch(unavailable)
  return img
}

function resize(view: EditorView, from: number, data: ImageData, width?: number) {
  if (view.state.readOnly || view.state.doc.sliceString(from, from + data.raw.length) !== data.raw) return
  const start = from + (data.wiki && !data.alt ? 3 + data.path.length : data.labelAt + data.alt.length)
  const end = from + data.labelEnd
  const insert = width == null ? "" : (data.wiki || data.alt ? "|" : "") + width
  if (view.state.doc.sliceString(start, end) !== insert)
    view.dispatch({ changes: { from: start, to: end, insert }, userEvent: "input.resize" })
}

function clampWidth(view: EditorView, width: number) {
  return Math.round(Math.max(20, Math.min(owner(view).contentDOM.clientWidth, width)))
}

function edit(view: EditorView, from: number, data: ImageData, box: HTMLElement, label: boolean) {
  // A Markdown destination includes its optional angle brackets and
  // title. A wiki target ends before the alias separator.
  const anchor = from + (label ? data.labelAt : data.wiki ? data.pathAt : data.labelEnd + 2)
  const head = from + (label ? data.labelEnd : data.wiki ? data.pathAt + data.path.length : data.raw.length - 1)
  const rect = box.getBoundingClientRect()
  const height = rect.height / view.scaleY, width = rect.width / view.scaleX
  const gap = Math.max(0, height - view.defaultLineHeight)
  view.focus()
  view.dispatch({ selection: { anchor, head }, scrollIntoView: true,
    effects: focusImage.of({ from, to: from + data.raw.length, edit: { height, width, gap, data } }) })
}

function exitEdit(view: EditorView) {
  const current = view.state.field(focus)
  if (current?.edit == null) return false
  const { from, to } = current
  view.dispatch({ selection: { anchor: from }, effects: focusImage.of({ from, to }) })
  return true
}

function remove(view: EditorView, range: ImageFocus, cut = false) {
  if (!view.state.readOnly) view.dispatch({ changes: { from: range.from, to: range.to }, selection: { anchor: range.from },
    userEvent: cut ? "delete.cut" : "delete.selection" })
  return true
}

const requests = new WeakMap<HTMLElement, AbortController>()
const pictures = new WeakMap<HTMLElement, Picture>()

function resizeHandle(view: EditorView, box: HTMLElement, img: HTMLImageElement, signal: AbortSignal) {
  const corner = box.ownerDocument.createElement("span")
  corner.className = "cm-lp-image-grip"
  corner.ondblclick = event => {
    event.preventDefault()
    resize(view, view.posAtDOM(box), pictures.get(box)!.data)
  }
  corner.onpointerdown = event => {
    if (!event.isPrimary || event.button || view.state.readOnly) return
    event.preventDefault()
    const { pointerId } = event, rect = img.getBoundingClientRect()
    const rtl = box.ownerDocument.defaultView!.getComputedStyle(box).direction === "rtl"
    const startX = rtl ? rect.right : rect.left
    const ratio = img.clientWidth / (img.clientHeight || 1)
    const original = img.getAttribute("width"), data = pictures.get(box)!.data
    let width: number | undefined
    const win = box.ownerDocument.defaultView!, drag = new win.AbortController()
    const cancel = () => {
      if (corner.hasPointerCapture(pointerId)) corner.releasePointerCapture(pointerId)
      finish()
    }
    const finish = (up?: PointerEvent) => {
      if (drag.signal.aborted || up && up.pointerId !== pointerId) return
      drag.abort()
      signal.removeEventListener("abort", cancel)
      corner.onpointermove = corner.onpointerup = corner.onlostpointercapture = null
      box.classList.remove("cm-lp-resizing")
      if (signal.aborted) return
      if (original == null) img.removeAttribute("width")
      else img.setAttribute("width", original)
      if (width != null && up?.type === "pointerup") resize(view, view.posAtDOM(box), data, width)
      view.requestMeasure()
    }
    signal.addEventListener("abort", cancel, { once: true })
    win.addEventListener("blur", cancel, { signal: drag.signal })
    win.addEventListener("keydown", key => {
      if (key.key !== "Escape") return
      key.preventDefault()
      key.stopPropagation()
      cancel()
    }, { capture: true, signal: drag.signal })
    corner.setPointerCapture(pointerId)
    corner.onpointermove = move => {
      if (move.pointerId !== pointerId || move.buttons !== 1) return
      if (width == null && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 5) return
      const x = Math.abs(move.clientX - startX) / view.scaleX, y = Math.abs(move.clientY - rect.top) / view.scaleY
      width = clampWidth(view, Math.max(x, y * ratio))
      img.width = width
      box.classList.add("cm-lp-resizing")
      view.requestMeasure()
    }
    corner.onpointerup = corner.onlostpointercapture = finish
  }
  return corner
}

class Picture extends WidgetType {
  constructor(readonly data: ImageData, readonly resolve: ImageResolver, readonly selected: boolean,
              readonly readOnly: boolean) { super() }
  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
  eq(other: Picture) {
    return this.data.raw === other.data.raw && this.resolve === other.resolve &&
      this.selected === other.selected && this.readOnly === other.readOnly
  }
  updateDOM(box: HTMLElement) {
    const previous = pictures.get(box)
    if (!previous || previous.resolve !== this.resolve || previous.data.path !== this.data.path ||
        previous.readOnly !== this.readOnly) return false
    this.sync(box)
    return true
  }
  sync(box: HTMLElement) {
    pictures.set(box, this)
    box.classList.toggle("cm-lp-image-selected", this.selected)
    const img = box.querySelector("img")
    if (!img) return
    caption(img, this.data)
    for (const attr of ["width", "height"] as const) {
      if (this.data[attr]) img[attr] = this.data[attr]
      else img.removeAttribute(attr)
    }
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("span")
    box.className = "cm-lp-image"
    box.tabIndex = -1
    // A long URL as a temporary label can scroll the entire grid before
    // the asset resolves. Show only the author's label while loading.
    box.textContent = this.data.alt || "\u200b"
    this.sync(box)
    const request = new AbortController()
    requests.set(box, request)
    const current = () => pictures.get(box)!
    function action(shape: string, label: string, run: () => void) {
      const button = doc.createElement("button")
      button.type = "button"
      button.title = label
      button.setAttribute("aria-label", label)
      button.append(outlineIcon(doc, shape))
      button.onclick = event => { event.stopPropagation(); if (!request.signal.aborted) run() }
      return button
    }
    const editButton = action("M5 4L1 8L5 12 M11 4L15 8L11 12 M9 2L7 14", "Edit image", () => edit(view, view.posAtDOM(box), current().data, box, false))
    const tools = doc.createElement("span")
    tools.className = "cm-lp-image-tools"
    tools.append(editButton)
    const fail = () => {
      if (request.signal.aborted) return
      view.dispatch({ effects: missingAt.of({ from: view.posAtDOM(box), data: current().data }) })
    }
    Promise.resolve().then(() => !request.signal.aborted && this.resolve(this.data.path, request.signal)).then(src => {
      if (request.signal.aborted) return
      if (!src) return fail()
      const img = doc.createElement("img")
      img.referrerPolicy = "no-referrer"
      img.onload = () => {
        if (request.signal.aborted) return
        // An SVG with only a viewBox can have a zero intrinsic flex basis.
        // Keep the browser's default size unless Markdown supplies dimensions.
        if (img.naturalWidth) img.style.setProperty("--cm-lp-natural", img.naturalWidth + "px")
        view.requestMeasure()
      }
      img.onerror = fail
      tools.prepend(action("M12 7A5 5 0 1 1 2 7A5 5 0 1 1 12 7 M11 11L15 15 M5 7H9 M7 5V9", "Zoom image", () => zoom(view, img, this.data.path, request.signal)))
      box.replaceChildren(img, tools)
      if (!this.readOnly) box.append(resizeHandle(view, box, img, request.signal))
      current().sync(box)
      img.src = src
    }).catch(fail)
    box.onpointerenter = () => box.classList.toggle("cm-lp-image-small", box.clientWidth < 80)
    box.onclick = event => {
      if (box.closest(".cm-lp-callout-box") || event.target !== box && (event.target as Element).tagName !== "IMG") return
      const { data, selected } = current()
      if (selected) {
        tools.querySelector<HTMLButtonElement>('[aria-label="Zoom image"]')?.click()
        return
      }
      const from = view.posAtDOM(box)
      view.focus()
      view.dispatch({ selection: { anchor: from }, effects: focusImage.of({ from, to: from + data.raw.length }), userEvent: "select.pointer" })
    }
    return box
  }
  destroy(dom: HTMLElement) {
    requests.get(dom)?.abort()
    pictures.delete(dom)
  }
}

function selected(view: EditorView) {
  const range = view.state.field(focus)
  const box = view.contentDOM.querySelector<HTMLElement>(".cm-lp-image-selected")
  if (!range || !box || range.edit != null) return
  const info = pictures.get(box)
  if (info && view.state.doc.sliceString(range.from, range.to) === info.data.raw)
    return { box, range, data: info.data }
}

function onImage(run: (view: EditorView, image: NonNullable<ReturnType<typeof selected>>) => void): Command {
  return view => {
    if (view.composing) return false
    const image = selected(view)
    if (!image) return false
    run(view, image)
    return true
  }
}

function sizeKey(step: -1 | 0 | 1) {
  return onImage((view, { box, data, range }) => {
    const img = box.querySelector("img")
    if (!img) return
    const units = (data.width || img.clientWidth) / 25
    const width = 25 * (step > 0 ? Math.floor(units) + 1 : Math.ceil(units) - 1)
    resize(view, range.from, data, step ? clampWidth(view, width) : undefined)
  })
}

function copy(event: ClipboardEvent, view: EditorView, cut: boolean) {
  const image = selected(view)
  if (!event.clipboardData || !image) return false
  event.clipboardData.setData("text/plain", image.data.raw)
  if (cut) remove(view, image.range, true)
  return true
}

// Copy already rendered pixels. Never refetch a host URL or attach
// credentials. The host can replace this item for native clipboards.
async function copyPixels(img: HTMLImageElement) {
  const doc = img.ownerDocument, win = doc.defaultView!
  try {
    const canvas = doc.createElement("canvas")
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const context = canvas.getContext("2d")
    if (!context || !canvas.width || !canvas.height) return
    context.drawImage(img, 0, 0)
    const png = new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(data => data ? resolve(data) : reject(new Error("Cannot encode image")), "image/png")
    })
    await win.navigator.clipboard.write([new win.ClipboardItem({ "image/png": png })])
  } catch {
    // The browser may deny clipboard access or disallow reading a cross-origin canvas.
    img.dispatchEvent(new win.CustomEvent("pickaxe-image-copy-error", { bubbles: true, composed: true }))
  }
}

const imageMenu = blockMenus.of((view, target, restore) => {
  const box = target === view.contentDOM ? selected(view)?.box : target.closest<HTMLElement>(".cm-lp-image")
  if (!box || box.closest(".cm-editor") !== view.dom) return
  const data = pictures.get(box)?.data, img = box.querySelector("img")
  if (!data || !img) return
  const from = view.posAtDOM(box), to = from + data.raw.length
  const { doc } = view.state, win = img.ownerDocument.defaultView!
  const current = () => {
    const editor = restore ? restore() : view
    if (!editor?.dom.isConnected || editor.state.readOnly || editor.composing ||
        editor === view && editor.state.doc !== doc || editor.state.sliceDoc(from, to) !== data.raw) return
    return editor
  }
  return {
    target: { kind: "image", from, to, value: data.path, width: data.width || undefined, height: data.height || undefined },
    items: [
      { id: "copyImage", label: imageLabels.copyImage, disabled: !win.navigator.clipboard?.write || !win.ClipboardItem,
        run() { if (current()) void copyPixels(img) } },
      { id: "removeImage", label: imageLabels.removeImage, run() {
        // Preserve the note's selection when right-clicking elsewhere.
        current()?.dispatch({ changes: { from, to }, userEvent: "delete.selection" })
      } },
      { id: "resetImageSize", label: imageLabels.resetImageSize, disabled: !data.width && !data.height, run() {
        const editor = current()
        if (editor && (data.width || data.height)) resize(editor, from, data)
      } },
    ],
  }
})

function imageRendering(resolve: ImageResolver) {
  const parsed = new NodeWeakMap<ReturnType<typeof readImage> | null>()
  const rendered = previewBlocks(["Image", "ImageEmbed"], (node, state, ranges) => {
    const { from, to } = node
    for (const set of state.facet(literalRanges)) {
      let literal = false
      set.between(from, from, (a, b) => { if (a <= from && b >= to) literal = true })
      if (literal) return
    }
    const current = state.field(focus)
    const active = current?.from === from && current.to === to
    let data = parsed.get(node)
    if (data === undefined) {
      data = readImage(node, state.doc.sliceString(from, to)) ?? null
      parsed.set(node, data)
    }
    if (!data) return
    if (active && current.edit) {
      const { edit } = current, row = state.doc.lineAt(from)
      const block = !state.facet(parentEditor).length && row.from === from && row.to === to
      const widget = new ImageGap(edit.data.path === data.path ? edit.data : data, block, block ? edit.gap : edit.height)
      ranges.push(Decoration.widget({ widget, block, side: block ? 1 : -1 }).range(block ? to : from))
    } else if (state.field(missing).get(from)?.raw === data.raw) {
      const row = state.doc.lineAt(from)
      const block = !state.facet(parentEditor).length && row.from === from && row.to === to
      const revealed = previewSelection(state).ranges.some(r => r.from <= to && r.to >= from)
      const widget = new MissingPicture(data, block, revealed)
      if (revealed) {
        revealLink(node, ranges)
        ranges.push(Decoration.widget({ widget, block, side: 1 }).range(to))
      } else {
        ranges.push(Decoration.replace({ widget, block, renderedLine: block }).range(from, to))
      }
    } else {
      const widget = new Picture(data, resolve, active, state.readOnly)
      ranges.push(Decoration.replace({ widget }).range(from, to))
    }
  }, { changed: tr => tr.startState.field(focus) !== tr.state.field(focus) || tr.startState.field(missing) !== tr.state.field(missing) })

  function horizontal(right: boolean): Command {
    return view => {
      const { state } = view, { main, ranges } = state.selection
      const current = state.field(focus)
      if (view.composing || current?.edit != null || ranges.length > 1 || !main.empty) return false
      if (current) {
        view.dispatch({ selection: { anchor: right ? current.to : current.from }, effects: focusImage.of(null),
          scrollIntoView: true, userEvent: "select" })
        return true
      }
      const pos = main.head
      let image: ImageFocus | null = null
      state.field(rendered).decorations.between(pos, pos, (from, to, deco) => {
        if (deco.spec.widget instanceof Picture && (right ? from : to) === pos) image = { from, to }
      })
      if (!image) return false
      view.dispatch({ effects: focusImage.of(image) })
      return true
    }
  }
  const editPath = onImage((view, { box, data, range }) => edit(view, range.from, data, box, false))
  const erase = onImage((view, { range }) => remove(view, range))
  return [
    inlineImage.of((view, node, raw, signal) => {
      const data = readImage(node, raw)
      return data && asset(view, data, resolve, signal)
    }), imageMenu,
    inlineKeys.of((view, key) => {
      const current = view.state.field(focus)
      return !!current && (key === "Enter" || (current.edit == null ? key === "Tab" : key === "Escape"))
    }),
    focus, missing, rendered,
    showTooltip.compute([focus, rendered], state => {
      const current = state.field(focus)
      if (!current?.edit) return null
      let gap: ImageGap | undefined
      state.field(rendered).decorations.between(current.from, current.to, (a, _b, d) => {
        if (d.spec.widget instanceof ImageGap && a === (d.spec.block ? current.to : current.from)) gap = d.spec.widget
      })
      if (!gap) return null
      const { data } = gap, { edit } = current
      return { pos: current.from, create(view) {
        const dom = view.dom.ownerDocument.createElement("div")
        dom.className = "cm-lp-image-preview"
        dom.style.maxWidth = (edit.data === data && edit.width || view.contentDOM.clientWidth) + "px"
        const request = new AbortController()
        dom.append(asset(view, data, resolve, request.signal, true))
        return { dom, destroy: () => request.abort() }
      } }
    }),
    EditorView.atomicRanges.compute([rendered], state => {
      const pictures = state.field(rendered).decorations.update({ filter: (_from, _to, d) => d.spec.widget instanceof Picture })
      return () => pictures
    }),
    EditorView.contentAttributes.from(focus, value => ({ class: value && value.edit == null ? "cm-lp-has-image" : "" })),
    Prec.highest(keymap.of([
      { key: "ArrowRight", run: horizontal(true) },
      { key: "ArrowLeft", run: horizontal(false) },
      { key: "Enter", run: view => {
        const current = view.state.field(focus), { main } = view.state.selection
        if (view.composing) return false
        if (current?.edit == null) return editPath(view)
        return (!main.empty || (main.head > current.from && main.head < current.to)) && exitEdit(view)
      } },
      { key: "Tab", run: onImage((view, { box, data, range }) => edit(view, range.from, data, box, true)) },
      { key: "Escape", run: exitEdit },
      { key: "Space", run: onImage((_, { box }) => box.querySelector<HTMLButtonElement>('[aria-label="Zoom image"]')?.click()) },
      { key: "Backspace", run: erase }, { key: "Delete", run: erase },
      { key: "+", run: sizeKey(1) }, { key: "=", run: sizeKey(1) },
      { key: "-", run: sizeKey(-1) }, { key: "0", run: sizeKey(0) },
    ])),
    Prec.high(EditorView.domEventHandlers({
      copy: (event, view) => copy(event, view, false),
      cut: (event, view) => copy(event, view, true),
      mousedown(event, view) {
        const current = view.state.field(focus)
        if (current && current.edit == null && !(event.target as Element).closest(".cm-lp-image-selected"))
          view.dispatch({ effects: focusImage.of(null) })
        return false
      },
    })),
  ]
}

export function images(resolve: ImageResolver): CoreFeature {
  return {
    inline: true,
    syntax: { defineNodes: ["ImageEmbed"], parseInline: [{
      name: "ImageEmbed", before: "Image",
      parse(cx, ch, pos) {
        if (ch !== 33 || cx.char(pos + 1) !== 91) return -1
        const match = wikiImage.exec(cx.text.slice(pos - cx.offset))
        return match ? cx.addElement(cx.elt("ImageEmbed", pos, pos + match[0].length)) : -1
      },
    }] },
    reveal: "never",
    theme: [linkText, viewerTheme, imageRendering(resolve), EditorView.baseTheme({
      "span.cm-lp-image-gap": { display: "inline-block", verticalAlign: "bottom", width: "0" },
      ".cm-tooltip.cm-lp-image-preview": { border: "none", background: "transparent", pointerEvents: "none",
        fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif", fontSize: "16px", lineHeight: "1.5" },
      ".cm-lp-image-preview img": { maxWidth: "100%", borderRadius: "4px" },
      ".cm-lp-image": { display: "inline-flex", verticalAlign: "bottom", position: "relative",
        maxWidth: "100%", overflowWrap: "anywhere", cursor: "default" },
      ".cm-lp-missing": { display: "block", background: "light-dark(#fafafa,#232323)", padding: "8px",
        borderRadius: "8px", textAlign: "center", fontSize: "14px", lineHeight: "1.5",
        color: "var(--cm-lp-muted,#888)", overflowWrap: "anywhere", textIndent: "0" },
      ".cm-lp-cell-image": { maxWidth: "100%", verticalAlign: "middle", borderRadius: "4px" },
      ".cm-lp-image img": { display: "block", maxWidth: "100%", borderRadius: "4px" },
      ".cm-lp-image img:not([width],[height])": { width: "var(--cm-lp-natural,auto)" },
      ".cm-lp-callout-box .cm-lp-image": { display: "inline" },
      ".cm-lp-callout-box .cm-lp-image img": { display: "inline", verticalAlign: "baseline" },
      ".cm-lp-callout-box .cm-lp-image img:not([width],[height])": { width: "auto" },
      ".cm-lp-callout-box :is(.cm-lp-image-tools,.cm-lp-image-grip)": { display: "none" },
      ".cm-lp-callout-box .cm-lp-missing": { display: "inline-block", boxSizing: "border-box", width: "100%", verticalAlign: "bottom" },
      ".cm-content.cm-lp-has-image": { caretColor: "transparent" },
      ".cm-lp-image-selected, .cm-lp-image-selected img": { cursor: "zoom-in", borderRadius: "8px" },
      ".cm-lp-image-selected::after": { content: '""', position: "absolute", inset: "0", pointerEvents: "none",
        borderRadius: "8px", boxShadow: "inset 0 0 0 2px var(--cm-lp-muted,#b3b3b3), inset 0 0 0 4px light-dark(white,#1c1c1c)" },
      ".cm-lp-image-grip": { position: "absolute", bottom: 0, insetInlineEnd: 0, width: "30px", height: "30px",
        maxHeight: "40%", maxWidth: "40%", touchAction: "none", cursor: "nwse-resize" },
      ".cm-lp-image-grip:dir(rtl)": { cursor: "nesw-resize" },
      ".cm-lp-image-grip::after": { content: '""', position: "absolute", bottom: "4px", insetInlineEnd: "4px",
        width: "9px", height: "9px", borderBottom: "3px solid white", borderInlineEnd: "3px solid white",
        borderEndEndRadius: "4px", filter: "drop-shadow(0 1px 2px #000)" },
      ".cm-lp-image-tools": { position: "absolute", insetInlineEnd: "8px", top: "8px", display: "flex", padding: "2px",
        borderRadius: "10px", gap: "2px", background: "light-dark(#fffc,#1c1c1ccc)", transition: "opacity 80ms",
        boxShadow: "0 1px 2px #0001, 0 0 6px #0001", zIndex: "1" },
      ".cm-lp-image:not(:hover):not(:focus-within):not(.cm-lp-image-selected) .cm-lp-image-tools, .cm-lp-image-small:not(.cm-lp-image-selected):not(:focus-within) .cm-lp-image-tools":
        { opacity: "0", pointerEvents: "none" },
      ".cm-lp-image:not(:hover) .cm-lp-image-grip:not(:hover)::after": { opacity: "0" },
      ".cm-lp-resizing .cm-lp-image-tools": { visibility: "hidden" },
      ".cm-lp-image button": { color: "var(--cm-lp-text,inherit)", width: "28px", height: "24px", border: 0, borderRadius: "8px",
        display: "flex", padding: "4px 6px", cursor: "default", background: "transparent" },
      ".cm-lp-image button:hover": { background: "light-dark(#0001,#fff2)" },
      ".cm-lp-image button svg": { width: "16px", height: "16px" },
    })],
    decorate(node, state, ranges) {
      if (node.name !== "Image" && node.name !== "ImageEmbed") return
      const current = state.field(focus)
      if (current?.edit != null && current.from === node.from && current.to === node.to)
        revealLink(node, ranges)
    },
  }
}
