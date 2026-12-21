import { Prec, StateEffect, StateField } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, keymap, type Command } from "@codemirror/view"
import { NodeWeakMap, type SyntaxNode } from "@lezer/common"
import { literalRanges, setPreviewMode } from "./index.js"
import type { CoreFeature } from "./core.js"
import { blockMenus, imageLabels } from "./block-menu.js"
import { linkText, revealLink } from "./markers.js"
import { previewBlocks } from "./preview-blocks.js"
import { inlineImage, inlineKeys, owner, type InlineImage } from "./inline-editor.js"

export type ImageResolver = (path: string, signal: AbortSignal) => string | undefined | Promise<string | undefined>

interface ImageFocus {
  from: number
  to: number
  editHeight?: number
}

const focusImage = StateEffect.define<ImageFocus | null>()
const focus = StateField.define<ImageFocus | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPreviewMode)) return null
      if (effect.is(focusImage)) return effect.value
    }
    if (!value) return null
    const from = tr.changes.mapPos(value.from, -1), to = tr.changes.mapPos(value.to, 1)
    if (to <= from) return null
    const { main, ranges } = tr.newSelection
    if (value.editHeight != null) {
      if (tr.selection && !tr.isUserEvent("select.pointer") && ranges.every(r => r.to < from || r.from > to)) return null
    } else if (ranges.length !== 1 || !main.empty || (main.head !== from && main.head !== to)) return null
    return { ...value, from, to }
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

// Static cells have no CodeMirror document of their own until activation.
// Render only the asset. The inline editor supplies selection and controls.
function staticImage(resolve: ImageResolver): InlineImage {
  return (view, node, raw, signal) => {
    const data = readImage(node, raw)
    if (!data) return
    const img = view.dom.ownerDocument.createElement("img")
    img.className = "cm-lp-cell-image"
    img.alt = data.alt || data.path
    img.referrerPolicy = "no-referrer"
    img.draggable = false
    if (data.width) img.width = data.width
    if (data.height) img.height = data.height
    const missing = () => {
      if (!signal.aborted) {
        img.replaceWith(img.alt)
        view.requestMeasure()
      }
    }
    img.onload = () => { if (!signal.aborted) view.requestMeasure() }
    img.onerror = missing
    Promise.resolve().then(() => !signal.aborted && resolve(data.path, signal)).then(src => {
      if (signal.aborted) return
      if (src) img.src = src
      else missing()
    }).catch(missing)
    return img
  }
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
  const anchor = from + (label ? data.labelAt : data.pathAt)
  const head = label ? from + data.labelEnd : anchor + data.path.length
  const editHeight = box.offsetHeight
  view.focus()
  view.dispatch({ selection: { anchor, head }, scrollIntoView: true,
    effects: focusImage.of({ from, to: from + data.raw.length, editHeight }) })
}

function exitEdit(view: EditorView) {
  const current = view.state.field(focus)
  if (current?.editHeight == null) return false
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
    const ratio = rect.width / (rect.height || 1)
    const original = img.getAttribute("width"), data = pictures.get(box)!.data
    let width: number | undefined
    corner.setPointerCapture(pointerId)
    corner.onpointermove = move => {
      if (move.pointerId !== pointerId || move.buttons !== 1) return
      const x = Math.abs(move.clientX - startX), y = Math.abs(move.clientY - rect.top)
      width = clampWidth(view, Math.max(x, y * ratio))
      img.width = width
      box.classList.add("cm-lp-resizing")
      view.requestMeasure()
    }
    const finish = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return
      corner.onpointermove = corner.onpointerup = corner.onlostpointercapture = null
      box.classList.remove("cm-lp-resizing")
      if (signal.aborted) return
      if (original == null) img.removeAttribute("width")
      else img.setAttribute("width", original)
      if (width != null && up.type === "pointerup") resize(view, view.posAtDOM(box), data, width)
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
    img.alt = this.data.alt || this.data.path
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
    function action(text: string, label: string, run: () => void) {
      const button = doc.createElement("button")
      button.type = "button"
      button.title = label
      button.setAttribute("aria-label", label)
      button.textContent = text
      button.onclick = event => { event.stopPropagation(); if (!request.signal.aborted) run() }
      return button
    }
    const editButton = action("</>", "Edit image", () => edit(view, view.posAtDOM(box), current().data, box, false))
    const tools = doc.createElement("span")
    tools.className = "cm-lp-image-tools"
    tools.append(editButton)
    const fail = () => {
      if (request.signal.aborted) return
      box.classList.add("cm-lp-missing")
      tools.replaceChildren(editButton)
      box.replaceChildren("“" + this.data.path + "” could not be found.", tools)
      view.requestMeasure()
    }
    Promise.resolve().then(() => !request.signal.aborted && this.resolve(this.data.path, request.signal)).then(src => {
      if (request.signal.aborted) return
      if (!src) return fail()
      const img = doc.createElement("img")
      img.referrerPolicy = "no-referrer"
      img.onload = () => { if (!request.signal.aborted) view.requestMeasure() }
      img.onerror = fail
      tools.prepend(action("⤢", "Zoom image", () => zoom(view, img, this.data.path, request.signal)))
      box.replaceChildren(img, tools)
      if (!this.readOnly) box.append(resizeHandle(view, box, img, request.signal))
      current().sync(box)
      img.src = src
    }).catch(fail)
    box.onclick = event => {
      if (event.target !== box && (event.target as Element).tagName !== "IMG") return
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

function zoom(view: EditorView, img: HTMLImageElement, path: string, signal: AbortSignal) {
  const doc = view.dom.ownerDocument
  const dialog = doc.createElement("dialog")
  dialog.className = "cm-lp-zoom"
  dialog.setAttribute("aria-label", path)
  const title = doc.createElement("div")
  const close = doc.createElement("button")
  close.type = "button"
  close.setAttribute("aria-label", "Close image")
  close.textContent = "×"
  close.onclick = () => dialog.close()
  const full = doc.createElement("img")
  full.draggable = false
  full.referrerPolicy = "no-referrer"
  const gallery = Array.from(owner(view).contentDOM.querySelectorAll<HTMLImageElement>(".cm-lp-image img, img.cm-lp-cell-image[src]"))
  if (!gallery.includes(img)) return
  let index = gallery.indexOf(img), level = 0, x = 0, y = 0
  const steps = [1, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 4, 4.8, 5.8, 7, 8.4, 10]
  function paint() {
    full.style.transform = "translate(" + x + "px," + y + "px) scale(" + steps[level] + ")"
    full.style.cursor = level ? "grab" : "zoom-in"
  }
  function changeZoom(delta: number) {
    level = Math.max(0, Math.min(steps.length - 1, level + delta))
    if (!level) x = y = 0
    paint()
  }
  function display(next: number) {
    index = (next + gallery.length) % gallery.length
    const picture = gallery[index]
    title.textContent = full.alt = picture.alt || path.split("/").pop()!
    full.src = picture.src
    x = y = level = 0
    paint()
  }
  display(index)
  dialog.append(title, close, full)
  dialog.onclick = event => { if (event.target === dialog) dialog.close() }
  dialog.onkeydown = event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case "ArrowRight": display(index + 1); break
      case "ArrowLeft": display(index - 1); break
      case "=": case "+": changeZoom(1); break
      case "-": changeZoom(-1); break
      case " ": dialog.close(); break
      default: return
    }
    event.preventDefault()
  }
  dialog.onwheel = event => {
    if (event.ctrlKey || event.metaKey) return
    event.preventDefault()
    changeZoom(-Math.sign(event.deltaY))
  }
  full.onpointerdown = event => {
    if (event.button || !event.isPrimary) return
    const { pointerId, clientX, clientY } = event, startX = x, startY = y
    full.setPointerCapture(pointerId)
    full.onpointermove = move => {
      if (!level || move.pointerId !== pointerId) return
      x = startX + move.clientX - clientX
      y = startY + move.clientY - clientY
      paint()
    }
    full.onpointerup = up => {
      if (up.pointerId !== pointerId) return
      if (Math.hypot(up.clientX - clientX, up.clientY - clientY) < 3) changeZoom(level ? -level : 3)
    }
    full.onlostpointercapture = () => { full.onpointermove = full.onpointerup = null }
  }
  const remove = () => dialog.remove()
  signal.addEventListener("abort", remove, { once: true })
  dialog.onclose = () => {
    signal.removeEventListener("abort", remove)
    remove()
    if (!signal.aborted) view.focus()
  }
  view.dom.append(dialog)
  dialog.showModal()
}

function selected(view: EditorView) {
  const range = view.state.field(focus)
  const box = view.contentDOM.querySelector<HTMLElement>(".cm-lp-image-selected")
  if (!range || !box || range.editHeight != null) return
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
    if (active && current.editHeight != null) {
      const row = state.doc.lineAt(from)
      if (row.from === from && row.to === to)
        ranges.push(Decoration.line({ attributes: { style: "min-height:" + current.editHeight + "px" } }).range(from))
      return
    }
    let data = parsed.get(node)
    if (data === undefined) {
      data = readImage(node, state.doc.sliceString(from, to)) ?? null
      parsed.set(node, data)
    }
    if (data) {
      const widget = new Picture(data, resolve, active, state.readOnly)
      ranges.push(Decoration.replace({ widget }).range(from, to))
    }
  }, { selection: false, changed: tr => tr.startState.field(focus) !== tr.state.field(focus) })

  function horizontal(right: boolean): Command {
    return view => {
      const { state } = view, { main, ranges } = state.selection
      const current = state.field(focus)
      if (view.composing || current?.editHeight != null || ranges.length > 1 || !main.empty) return false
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
    inlineImage.of(staticImage(resolve)), imageMenu,
    inlineKeys.of((view, key) => {
      const current = view.state.field(focus)
      return !!current && (key === "Enter" || (current.editHeight == null ? key === "Tab" : key === "Escape"))
    }),
    focus, rendered, EditorView.atomicRanges.of(view => view.state.field(rendered).decorations),
    EditorView.contentAttributes.from(focus, value => ({ class: value && value.editHeight == null ? "cm-lp-has-image" : "" })),
    Prec.highest(keymap.of([
      { key: "ArrowRight", run: horizontal(true) },
      { key: "ArrowLeft", run: horizontal(false) },
      { key: "Enter", run: view => {
        const current = view.state.field(focus), { main } = view.state.selection
        if (view.composing) return false
        if (current?.editHeight == null) return editPath(view)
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
        if (current && current.editHeight == null && !(event.target as Element).closest(".cm-lp-image-selected"))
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
    theme: [linkText, imageRendering(resolve), EditorView.baseTheme({
      ".cm-lp-image": { display: "inline-flex", verticalAlign: "bottom", position: "relative",
        maxWidth: "100%", overflowWrap: "anywhere", borderRadius: "8px", textAlign: "center", cursor: "default" },
      ".cm-lp-missing:only-of-type": { width: "100%", paddingBlock: ".5em", background: "#8881" },
      ".cm-lp-cell-image": { maxWidth: "100%", verticalAlign: "middle", borderRadius: "4px" },
      ".cm-lp-image img": { display: "block", maxWidth: "100%", borderRadius: "inherit" },
      ".cm-content.cm-lp-has-image": { caretColor: "transparent" },
      ".cm-lp-image-selected": { cursor: "zoom-in" },
      ".cm-lp-image-selected::after": { content: '""', position: "absolute", inset: "0", pointerEvents: "none",
        borderRadius: "inherit", boxShadow: "inset 0 0 0 2px var(--cm-lp-muted,#b3b3b3), inset 0 0 0 4px light-dark(white,#1c1c1c)" },
      ".cm-lp-image-grip": { position: "absolute", bottom: 0, insetInlineEnd: 0, width: "30px", height: "30px",
        maxHeight: "40%", maxWidth: "40%", touchAction: "none", cursor: "nwse-resize" },
      ".cm-lp-image-grip:dir(rtl)": { cursor: "nesw-resize" },
      ".cm-lp-image-grip::after": { content: '""', position: "absolute", bottom: "4px", insetInlineEnd: "4px",
        width: "9px", height: "9px", borderBottom: "3px solid white", borderInlineEnd: "3px solid white",
        borderEndEndRadius: "4px", filter: "drop-shadow(0 1px 2px #000)" },
      ".cm-lp-image-tools": { position: "absolute", insetInlineEnd: ".25em", top: ".25em", display: "flex", gap: ".2em" },
      ".cm-lp-image:not(:hover):not(:focus-within):not(.cm-lp-image-selected) :is(.cm-lp-image-tools, .cm-lp-image-grip)": { opacity: "0" },
      ".cm-lp-resizing .cm-lp-image-tools": { visibility: "hidden" },
      ".cm-lp-image button, .cm-lp-zoom button": { color: "white", background: "#111b", border: 0,
        borderRadius: "4px", padding: ".25em .45em", cursor: "pointer", fontSize: "16px" },
      ".cm-lp-zoom[open]": { display: "grid", placeItems: "center", margin: "0", padding: "0",
        overflow: "hidden", width: "100vw", height: "100dvh", maxWidth: "none", maxHeight: "none",
        border: 0, background: "#000e", color: "white" },
      ".cm-lp-zoom button": { position: "absolute", zIndex: "1", top: ".3em", right: ".3em", fontSize: "24px" },
      ".cm-lp-zoom div": { position: "absolute", zIndex: "1", top: ".7em" },
      ".cm-lp-zoom img": { maxWidth: "95vw", maxHeight: "calc(95dvh - 3rem)", objectFit: "contain", touchAction: "none" },
    })],
    decorate(node, state, ranges) {
      if (node.name !== "Image" && node.name !== "ImageEmbed") return
      const current = state.field(focus)
      if (current?.editHeight != null && current.from === node.from && current.to === node.to)
        revealLink(node, ranges)
    },
  }
}
