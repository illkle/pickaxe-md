import { Decoration, EditorView } from "@codemirror/view"
import type { PreviewFeature } from "./index.js"

export interface LinkOptions {
  onOpenLink?: (url: string, view: EditorView) => void
  onTagClick?: (tag: string, view: EditorView) => void
}

const hidden = Decoration.replace({})

/** The host decides whether to navigate or search. No URL is loaded by the extension. */
export function links(options: LinkOptions = {}): PreviewFeature {
  return {
    reveal: "span",
    theme: [
      EditorView.baseTheme({
        ".cm-lp-link": { color: "var(--cm-lp-accent, #7d68d6)", textDecoration: "underline" },
        ".cm-lp-tag": { color: "var(--cm-lp-accent, #7d68d6)", backgroundColor: "#8472cc20", borderRadius: "4px" },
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
      if (ref.name !== "Link" && ref.name !== "Autolink") return
      const node = ref.node
      const url = node.getChild("URL")
      const [left, right] = node.getChildren("LinkMark")
      if (!url || !left || !right || left.to >= right.from) return
      const value = state.doc.sliceString(url.from, url.to).replace(/^<(.+)>$/, "$1")
      if (!/^(?:https?:\/\/|mailto:)\S+$/i.test(value)) return
      // Replacements produced by view plugins must stay on a single line.
      if (state.doc.lineAt(right.from).to < ref.to) return
      const mark = Decoration.mark({ class: "cm-lp-link", attributes: { "data-lp-url": value, title: value } })
      ranges.push(hidden.range(left.from, left.to), mark.range(left.to, right.from),
                  hidden.range(right.from, ref.to))
    },
  }
}
