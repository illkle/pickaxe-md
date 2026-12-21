import { Facet } from "@codemirror/state"
import { EditorView, ViewPlugin } from "@codemirror/view"
import { previewMode } from "./index.js"

export type PreviewContent = string | HTMLElement
type Content = PreviewContent | undefined
type Provider = (view: EditorView, target: HTMLElement) => {
  requireModifier: boolean
  load: (signal: AbortSignal) => Content | Promise<Content>
} | undefined
const providers = Facet.define<Provider>()

// Keep pointer state out of the document. Native popovers keep the card
// above scrolling table cells, and leave the editing selection untouched.
const behavior = ViewPlugin.define(view => {
  const doc = view.dom.ownerDocument
  const win = doc.defaultView!
  const apple = /Mac|iP(hone|ad|od)/.test(win.navigator.platform)
  const modified = (e: MouseEvent | KeyboardEvent) => apple ? e.metaKey : e.ctrlKey
  let hover: { target: HTMLElement, cancel: () => void } | undefined
  function enter(event: MouseEvent) {
    if (event.buttons || hover?.target.contains(event.target as Node)) return
    const hit = (event.target as Element).closest<HTMLElement>("[data-lp-target],[data-lp-note],[data-lp-preview]")
    if (!hit || hit.closest(".cm-editor") !== view.dom) return
    const target = hit
    let provider: ReturnType<Provider>
    for (const get of view.state.facet(providers)) if ((provider = get(view, target))) break
    if (!provider) return
    hover?.cancel()
    const { requireModifier, load } = provider
    const controller = new win.AbortController()
    const { signal } = controller
    let pending = false, card: HTMLElement | undefined
    let showTimer: number | undefined, closeTimer: number | undefined
    const cancel = () => {
      if (signal.aborted) return
      win.clearTimeout(showTimer)
      win.clearTimeout(closeTimer)
      controller.abort()
      card?.remove()
      hover = undefined
    }
    hover = { target, cancel }

    function stay() { win.clearTimeout(closeTimer) }
    function leave() {
      win.clearTimeout(closeTimer)
      if (!card) cancel()
      else closeTimer = win.setTimeout(cancel, 300)
    }
    function position() {
      if (!card || !target.isConnected) return cancel()
      const link = target.getBoundingClientRect(), box = card.getBoundingClientRect()
      const available = win.innerHeight - link.bottom
      const top = available < box.height + 10 && link.top > available ? link.top - box.height - 10 : link.bottom + 10
      const left = win.getComputedStyle(target).direction === "rtl" ? link.right - box.width : link.left
      card.style.left = Math.max(4, Math.min(win.innerWidth - box.width - 4, left)) + "px"
      card.style.top = Math.max(4, Math.min(win.innerHeight - box.height - 4, top)) + "px"
    }
    function schedule() {
      if (pending) return
      pending = true
      showTimer = win.setTimeout(async () => {
        let content: Content
        try { content = await load(signal) } catch { content = undefined }
        if (signal.aborted) return
        if (!content || !target.isConnected) return cancel()
        card = doc.createElement("div")
        card.className = "cm-lp-preview"
        card.setAttribute("popover", "manual")
        card.setAttribute("role", "tooltip")
        card.append(content)
        card.addEventListener("mouseenter", stay, { signal })
        card.addEventListener("mouseleave", leave, { signal })
        win.addEventListener("resize", position, { signal })
        view.scrollDOM.addEventListener("scroll", position, { signal })
        view.dom.append(card)
        card.showPopover?.()
        position()
      }, 300)
    }

    target.addEventListener("mouseenter", stay, { signal })
    target.addEventListener("mouseleave", leave, { signal })
    doc.addEventListener("mousedown", e => {
      if (!card?.contains(e.target as Node)) cancel()
    }, { signal, capture: true })
    doc.addEventListener("keydown", e => {
      if (e.key === "Escape" || !pending && (e.key.startsWith("Arrow") || e.key.length === 1)) cancel()
      else if (modified(e)) schedule()
    }, { signal })
    win.addEventListener("blur", cancel, { signal })
    if (!requireModifier || modified(event)) schedule()
  }
  view.contentDOM.addEventListener("mouseover", enter)
  // After a click the target can remain under the pointer. Browsers
  // then send a move without another mouseover.
  view.contentDOM.addEventListener("mousemove", enter)
  return {
    update(update) {
      if (update.docChanged || update.selectionSet || previewMode(update.startState) !== previewMode(update.state) ||
          update.startState.facet(providers) !== update.state.facet(providers))
        hover?.cancel()
    },
    destroy() {
      view.contentDOM.removeEventListener("mouseover", enter)
      view.contentDOM.removeEventListener("mousemove", enter)
      hover?.cancel()
    },
  }
})

const theme = EditorView.baseTheme({
  ".cm-lp-preview": {
    position: "fixed", zIndex: "30", inset: "auto", margin: "0", boxSizing: "border-box",
    font: "15px/1.3 -apple-system, system-ui, sans-serif", color: "inherit", textAlign: "start",
    width: "min(452px,80vw)", maxHeight: "min(70vh,600px)", overflow: "auto", overscrollBehavior: "contain",
    background: "light-dark(#fff,#1c1c1c)", border: "1px solid var(--cm-lp-border,#8885)", borderRadius: "8px",
    boxShadow: "0 1px 2px #0002, 0 3px 7px #0003, 0 15px 30px #0004",
    padding: "16px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text",
  },
})

export function linkPreview(provider: Provider) {
  return [providers.of(provider), behavior, theme]
}
