import { previewSelection } from "./index.js"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { CoreFeature } from "./core.js"

export type ImageResolver = (path: string, signal: AbortSignal) => string | undefined | Promise<string | undefined>
const requests = new WeakMap<HTMLElement, AbortController>()

class Picture extends WidgetType {
  constructor(readonly path: string, readonly alt: string, readonly width: number, readonly height: number,
              readonly resolve: ImageResolver, readonly offset: number, readonly active: boolean) { super() }
  eq(other: Picture) {
    return this.path === other.path && this.alt === other.alt && this.width === other.width &&
      this.height === other.height && this.resolve === other.resolve &&
      this.offset === other.offset && this.active === other.active
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("span")
    box.className = "cm-lp-image"
    box.tabIndex = 0
    if (this.active) box.classList.add("cm-lp-image-active")
    box.textContent = this.alt || this.path
    const request = new AbortController()
    requests.set(box, request)
    function action(text: string, label: string, run: () => void) {
      const button = doc.createElement("button")
      button.type = "button"
      button.title = label
      button.setAttribute("aria-label", label)
      button.textContent = text
      button.onclick = event => { event.stopPropagation(); run() }
      return button
    }
    const edit = action("</>", "Edit image", () => {
      const anchor = view.posAtDOM(box) + this.offset
      view.dispatch({ selection: { anchor, head: anchor + this.path.length }, scrollIntoView: true })
      view.focus()
    })
    const zoom = (img: HTMLImageElement) => {
      const dialog = doc.createElement("dialog")
      dialog.className = "cm-lp-zoom"
      dialog.setAttribute("aria-label", this.path)
      const title = doc.createElement("div")
      title.textContent = this.path.split("/").pop()!
      const full = img.cloneNode() as HTMLImageElement
      full.removeAttribute("width")
      full.removeAttribute("height")
      dialog.append(title, action("×", "Close image", () => dialog.close()), full)
      dialog.onclick = event => { if (event.target === dialog) dialog.close() }
      const remove = () => dialog.remove()
      request.signal.addEventListener("abort", remove, { once: true })
      dialog.onclose = () => {
        request.signal.removeEventListener("abort", remove)
        remove()
      }
      view.dom.append(dialog)
      dialog.showModal()
    }
    const fail = () => {
      if (request.signal.aborted) return
      box.classList.add("cm-lp-missing")
      box.textContent = "“" + this.path + "” could not be found."
      const tools = doc.createElement("span")
      tools.className = "cm-lp-image-tools"
      tools.append(edit)
      box.append(tools)
      view.requestMeasure()
    }
    Promise.resolve().then(() => this.resolve(this.path, request.signal)).then(src => {
      if (request.signal.aborted) return
      if (!src) return fail()
      const img = doc.createElement("img")
      img.alt = this.alt
      if (this.width) img.width = this.width
      if (this.height) img.height = this.height
      img.onload = () => { if (!request.signal.aborted) view.requestMeasure() }
      img.onerror = fail
      img.src = src
      const tools = doc.createElement("span")
      tools.className = "cm-lp-image-tools"
      tools.append(action("⤢", "Zoom image", () => zoom(img)), edit)
      box.replaceChildren(img, tools)
    }).catch(fail)
    box.onclick = () => box.focus()
    box.onkeydown = event => {
      if (event.target !== box) return
      if (event.key === "Escape") view.focus()
      else if (event.key === "Enter") edit.click()
      else return
      event.preventDefault()
    }
    return box
  }
  destroy(dom: HTMLElement) { requests.get(dom)?.abort() }
}

export function images(resolve: ImageResolver): CoreFeature {
  return {
    syntax: { defineNodes: ["ImageEmbed"], parseInline: [{
      name: "ImageEmbed", before: "Image",
      parse(cx, ch, pos) {
        if (ch !== 33 || cx.char(pos + 1) !== 91) return -1
        const match = /^!\[\[[^\]\n|]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:\|[^\]\n]+)?\]\]/i.exec(cx.text.slice(pos - cx.offset))
        return match ? cx.addElement(cx.elt("ImageEmbed", pos, pos + match[0].length)) : -1
      },
    }] },
    reveal: "never",
    theme: EditorView.baseTheme({
      ".cm-lp-image": { display: "inline-block", position: "relative", maxWidth: "100%", borderRadius: "6px",
        background: "#8881", textAlign: "center", fontSize: ".9em", cursor: "text" },
      ".cm-lp-missing:only-of-type": { width: "100%", paddingBlock: ".5em" },
      ".cm-lp-image img": { display: "block", maxWidth: "100%", borderRadius: "inherit" },
      ".cm-lp-image-active": { display: "block", width: "fit-content" },
      ".cm-lp-image:focus-within": { outline: "2px solid var(--cm-lp-accent,#9870ea)" },
      ".cm-lp-image-tools": { position: "absolute", insetInlineEnd: ".25em", top: ".25em", display: "flex", gap: ".2em" },
      ".cm-lp-image:not(:hover):not(:focus-within) .cm-lp-image-tools": { opacity: "0" },
      ".cm-lp-image button, .cm-lp-zoom button": { color: "white", background: "#111b", border: 0,
        borderRadius: "4px", padding: ".25em .45em", cursor: "pointer", fontSize: "16px" },
      ".cm-lp-zoom[open]": { display: "grid", placeItems: "center", gridTemplateRows: "3rem 1fr",
        margin: "0", padding: "0", width: "100vw", height: "100dvh", maxWidth: "none", maxHeight: "none",
        border: 0, background: "#000e", color: "white" },
      ".cm-lp-zoom button": { position: "absolute", top: ".3em", right: ".3em", fontSize: "24px" },
      ".cm-lp-zoom img": { width: "95vw", height: "calc(95dvh - 3rem)", objectFit: "contain" },
    }),
    decorate(n, state, ranges) {
      if (n.name !== "Image" && n.name !== "ImageEmbed") return
      const raw = state.sliceDoc(n.from, n.to)
      if (raw.includes("\n")) return
      let path: string, alt: string, offset = 3
      if (n.name === "ImageEmbed") {
        const parts = raw.slice(3, -2).split("|")
        path = parts[0]
        alt = parts[1] || ""
      } else {
        const url = n.node.getChild("URL")
        if (!url) return
        path = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "")
        offset = url.from - n.from + Number(raw[url.from - n.from] === "<")
        alt = raw.slice(2, raw.lastIndexOf("](", url.from - n.from))
      }
      const size = /(?:^|\|)(\d{1,5})(?:x(\d{1,5}))?$/.exec(alt)
      if (size) alt = alt.slice(0, size.index)
      const active = previewSelection(state).ranges.some(r => r.from <= n.to && r.to >= n.from)
      const widget = new Picture(path, alt || path, Number(size?.[1] || 0), Number(size?.[2] || 0),
        resolve, offset - (active ? n.to - n.from : 0), active)
      ranges.push(active ? Decoration.widget({ widget, side: 1 }).range(n.to) : Decoration.replace({ widget }).range(n.from, n.to))
    },
  }
}
