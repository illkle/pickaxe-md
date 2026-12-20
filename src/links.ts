import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"
import { conceal, touchesInline } from "./markers.js"

export interface LinkOptions {
  onOpenLink?: (url: string, view: EditorView) => void
  onTagClick?: (tag: string, view: EditorView) => void
}

/** The host decides whether to navigate or search. No URL is loaded by the extension. */
export function links(options: LinkOptions = {}): PreviewFeature {
  return {
    reveal: "never",
    theme: [
      EditorView.baseTheme({
        ".cm-lp-link": { color: "var(--cm-lp-accent, #7d68d6)", textDecoration: "underline" },
        ".cm-lp-tag": { color: "var(--cm-lp-accent, #7d68d6)", backgroundColor: "color-mix(in srgb, var(--cm-lp-interactive,#8a5cf5) 10%, transparent)",
          borderRadius: "1em", padding: ".25em .65em", fontSize: ".875em" },
      }),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false
          const target = (event.target as Element).closest<HTMLElement>("[data-lp-url], [data-lp-tag]")
          if (!target) return false
          const { lpUrl, lpTag } = target.dataset
          if (lpUrl && options.onOpenLink) options.onOpenLink(lpUrl, view)
          else if (lpTag && options.onTagClick) options.onTagClick(lpTag, view)
          else return false
          event.preventDefault()
          return true
        },
      }),
    ],
    decorate(ref, state, ranges) {
      if (ref.name === "Hashtag") {
        ranges.push(Decoration.mark({
          class: "cm-lp-tag", attributes: { "data-lp-tag": state.doc.sliceString(ref.from + 1, ref.to) },
        }).range(ref.from, ref.to))
        return
      }
      if (ref.name === "URL") {
        const parent = ref.node.parent?.name
        if (parent && ["Link", "Image", "Autolink", "LinkReference"].includes(parent)) return
        const url = destination(state.doc.sliceString(ref.from, ref.to), true)
        if (url) ranges.push(linkMark(url, false).range(ref.from, ref.to))
        return
      }
      if (ref.name !== "Link" && ref.name !== "Autolink") return
      const node = ref.node
      const url = node.getChild("URL")
      const [left, right] = node.getChildren("LinkMark")
      if (!url || !left || !right || left.to >= right.from) return
      const value = destination(state.doc.sliceString(url.from, url.to), ref.name === "Autolink")
      if (!value) return
      const active = touchesInline(ref, state)
      const mark = linkMark(value, !active && ref.name === "Link")
      ranges.push(mark.range(left.to, right.from))
      if (active || state.doc.lineAt(right.from).to < ref.to) {
        const marker = Decoration.mark({ class: "cm-lp-mark" })
        ranges.push(marker.range(left.from, left.to), marker.range(right.from, ref.to))
      } else conceal(ranges, left.from, left.to, right.from, ref.to)
    },
  }
}

function linkMark(value: string, icon: boolean) {
  return Decoration.mark({
    class: icon ? "cm-lp-link cm-lp-link-icon" : "cm-lp-link",
    attributes: { "data-lp-url": value, title: value },
  })
}

function destination(text: string, auto: boolean) {
  const value = text.replace(/^<(.+)>$/, (_, url: string) => url.replace(/ /g, "%20")).replace(/\\([()])/g, "$1")
  if (/^(?:https?:\/\/|mailto:)\S+$/i.test(value)) return value
  if (auto && /^www\./i.test(value)) return "https://" + value
  if (auto && /^[^\s:@]+@[^\s:@]+$/.test(value)) return "mailto:" + value
  return null
}
