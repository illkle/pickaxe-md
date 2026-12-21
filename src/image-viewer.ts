import { EditorView } from "@codemirror/view"
import { outlineIcon } from "./icon.js"
import { owner } from "./inline-editor.js"

// The gallery is a view of already resolved assets. Navigation, pan and
// zoom never dispatch a Markdown change or request another attachment.
export function zoom(view: EditorView, img: HTMLImageElement, path: string, signal: AbortSignal) {
  const doc = view.dom.ownerDocument, win = doc.defaultView!
  const gallery = Array.from(owner(view).contentDOM.querySelectorAll<HTMLImageElement>(".cm-lp-image img[src], img.cm-lp-cell-image[src]"))
  if (!gallery.includes(img) || signal.aborted) return
  const dialog = doc.createElement("dialog")
  dialog.className = "cm-lp-zoom"
  const title = doc.createElement("div")
  const close = doc.createElement("button")
  close.type = "button"
  close.setAttribute("aria-label", "Close image")
  close.append(outlineIcon(doc, "M3 3L13 13 M13 3L3 13"))
  close.onclick = () => dialog.close()
  const full = doc.createElement("img")
  full.draggable = false
  full.referrerPolicy = "no-referrer"
  dialog.append(title, close, full)

  let index = gallery.indexOf(img), scale = 1, x = 0, y = 0, animation = 0
  function stop() {
    win.cancelAnimationFrame(animation)
    animation = 0
  }
  function paint() {
    const bound = (n: number, extra: number) => extra <= 0 ? 0 : Math.max(-extra / 2, Math.min(extra / 2, n))
    x = bound(x, full.offsetWidth * scale - dialog.clientWidth)
    y = bound(y, full.offsetHeight * scale - dialog.clientHeight)
    full.style.transform = "translate(" + x + "px," + y + "px) scale(" + scale + ")"
    full.style.cursor = scale > 1 ? "grab" : "auto"
    dialog.classList.toggle("cm-lp-zoomed", scale > 1)
  }
  function setZoom(value: number, at?: MouseEvent) {
    stop()
    const next = Math.max(1, Math.min(10, value))
    if (at) {
      // Hold the pixel underneath the cursor still during a pinch.
      const dx = at.clientX - dialog.clientWidth / 2, dy = at.clientY - dialog.clientHeight / 2
      x = dx + (x - dx) * next / scale
      y = dy + (y - dy) * next / scale
    }
    scale = next
    paint()
  }
  function display(next: number) {
    index = (next + gallery.length) % gallery.length
    const picture = gallery[index]
    title.textContent = full.alt = picture.alt
    dialog.setAttribute("aria-label", picture.alt || picture.getAttribute("aria-label") || path)
    full.src = picture.src
    x = y = 0
    setZoom(1)
  }

  dialog.onclick = event => { if (event.target === dialog) dialog.close() }
  dialog.onkeydown = event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case "ArrowRight": display(index + 1); break
      case "ArrowLeft": display(index - 1); break
      case "=": case "+": setZoom(Math.ceil(scale * 12 - 1e-8) / 10); break
      case "-": setZoom(Math.floor(scale * 10 / 1.2 + 1e-8) / 10); break
      case " ": dialog.close(); break
      default: return
    }
    event.preventDefault()
  }
  dialog.onwheel = event => {
    event.preventDefault()
    if (event.ctrlKey || event.metaKey) setZoom(scale - event.deltaY / 150, event)
    else if (scale > 1) {
      stop()
      x -= event.deltaX * 1.5
      y -= event.deltaY * 1.5
      paint()
    }
  }
  full.ondblclick = event => {
    if (scale > 1) setZoom(1)
    else {
      x = (dialog.clientWidth / 2 - event.clientX) * 2.5
      y = (dialog.clientHeight / 2 - event.clientY) * 2.5
      setZoom(2.5)
    }
  }
  full.onpointerdown = event => {
    if (event.button || !event.isPrimary || scale === 1) return
    stop()
    const { pointerId, clientX, clientY } = event, startX = x, startY = y
    let previous = event, vx = 0, vy = 0
    full.setPointerCapture(pointerId)
    full.onpointermove = move => {
      if (move.pointerId !== pointerId) return
      const time = Math.max(1, move.timeStamp - previous.timeStamp)
      vx = (move.clientX - previous.clientX) / time
      vy = (move.clientY - previous.clientY) / time
      previous = move
      x = startX + move.clientX - clientX
      y = startY + move.clientY - clientY
      paint()
    }
    full.onpointerup = up => {
      if (up.pointerId !== pointerId || up.timeStamp - previous.timeStamp > 80) return
      let then = win.performance.now()
      const coast = (now: number) => {
        const dt = Math.max(0, Math.min(now - then, 50))
        then = now
        const friction = Math.exp(-dt / 300)
        const dx = vx * dt, dy = vy * dt
        x += dx
        y += dy
        paint()
        vx *= friction
        vy *= friction
        if (Math.hypot(vx, vy) > 0.01) animation = win.requestAnimationFrame(coast)
      }
      animation = win.requestAnimationFrame(coast)
    }
    full.onlostpointercapture = () => { full.onpointermove = full.onpointerup = null }
  }
  const remove = () => {
    stop()
    win.removeEventListener("resize", paint)
    signal.removeEventListener("abort", remove)
    dialog.remove()
  }
  signal.addEventListener("abort", remove, { once: true })
  win.addEventListener("resize", paint)
  dialog.onclose = () => {
    remove()
    if (!signal.aborted) view.focus()
  }
  view.dom.append(dialog)
  dialog.showModal()
  display(index)
}

export const viewerTheme = EditorView.baseTheme({
  ".cm-lp-zoom[open]": { display: "flex", alignItems: "center", justifyContent: "center", margin: "0", padding: "0",
    overflow: "hidden", width: "100vw", height: "100dvh", maxWidth: "none", maxHeight: "none",
    border: 0, background: "rgb(0 0 0 / 90%)", color: "white", userSelect: "none", touchAction: "none" },
  ".cm-lp-zoom::backdrop": { background: "transparent" },
  ".cm-lp-zoom button": { color: "white", background: "transparent", border: 0, borderRadius: "8px",
    padding: "4px", cursor: "default", width: "24px", height: "24px", position: "absolute", zIndex: "2", top: "6px", right: "12px" },
  ".cm-lp-zoom button:hover": { background: "#ffffff20" },
  ".cm-lp-zoom div": { position: "absolute", zIndex: "1", top: 0, left: 0, right: 0, height: "24px", lineHeight: "24px",
    padding: "6px 48px 0", font: "13px/24px system-ui, sans-serif", overflow: "hidden", whiteSpace: "nowrap",
    textOverflow: "ellipsis", textAlign: "center", pointerEvents: "none", background: "linear-gradient(#0006, transparent)" },
  ".cm-lp-zoomed div": { opacity: "0" },
  ".cm-lp-zoom img": { maxWidth: "100%", maxHeight: "100%", boxSizing: "border-box", padding: "8px", objectFit: "contain" },
})
