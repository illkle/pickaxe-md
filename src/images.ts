import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { CoreFeature } from "./core.js"

export type ImageResolver = (path: string, signal: AbortSignal) => string | undefined | Promise<string | undefined>
const requests = new WeakMap<HTMLElement, AbortController>()

class Picture extends WidgetType {
  constructor(readonly path: string, readonly alt: string, readonly width: number, readonly height: number,
              readonly resolve: ImageResolver) { super() }
  eq(other: Picture) {
    return this.path === other.path && this.alt === other.alt && this.width === other.width &&
      this.height === other.height && this.resolve === other.resolve
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const box = doc.createElement("span")
    box.className = "cm-lp-image"
    box.textContent = this.alt || this.path
    const request = new AbortController()
    requests.set(box, request)
    const fail = () => {
      if (request.signal.aborted) return
      box.classList.add("cm-lp-missing")
      box.textContent = "“" + this.path + "” could not be found."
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
      box.replaceChildren(img)
    }).catch(fail)
    box.onclick = () => {
      view.dispatch({ selection: { anchor: view.posAtDOM(box) } })
      view.focus()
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
    reveal: "span",
    theme: EditorView.baseTheme({
      ".cm-lp-image": { display: "inline-block", maxWidth: "100%", borderRadius: "6px",
        background: "#8881", textAlign: "center", fontSize: ".9em", cursor: "text" },
      ".cm-lp-missing:only-of-type": { width: "100%", paddingBlock: ".5em" },
      ".cm-lp-image img": { display: "block", maxWidth: "100%" },
    }),
    decorate(n, state, ranges) {
      if (n.name !== "Image" && n.name !== "ImageEmbed") return
      const raw = state.sliceDoc(n.from, n.to)
      if (raw.includes("\n")) return
      let path: string, alt: string
      if (n.name === "ImageEmbed") {
        const parts = raw.slice(3, -2).split("|")
        path = parts[0]
        alt = parts[1] || ""
      } else {
        const url = n.node.getChild("URL")
        if (!url) return
        path = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "")
        alt = raw.slice(2, raw.lastIndexOf("](", url.from - n.from))
      }
      const size = /(?:^|\|)(\d{1,5})(?:x(\d{1,5}))?$/.exec(alt)
      if (size) alt = alt.slice(0, size.index)
      const widget = new Picture(path, alt || path, Number(size?.[1] || 0), Number(size?.[2] || 0), resolve)
      ranges.push(Decoration.replace({ widget }).range(n.from, n.to))
    },
  }
}
