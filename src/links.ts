import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { owner } from "./inline-editor.js"
import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode, Tree } from "@lezer/common"
import type { PreviewFeature } from "./index.js"
import { conceal, externalDestination as destination, linkGestures, linkText, revealLink, touchesInline } from "./markers.js"

export interface LinkOptions {
  onOpenLink?: (url: string, view: EditorView, event: MouseEvent) => void
  onTagClick?: (tag: string, view: EditorView, event: MouseEvent) => void
}

const definitions = new WeakMap<Tree, Map<string, string>>()
function reference(state: EditorState, label: string) {
  const tree = syntaxTree(state)
  let values = definitions.get(tree)
  if (!values) {
    const found = new Map<string, string>()
    tree.iterate({ enter(node) {
      if (node.name !== "LinkReference") return
      const key = node.node.getChild("LinkLabel"), url = node.node.getChild("URL")
      if (!key || !url) return
      const id = state.doc.sliceString(key.from + 1, key.to - 1).trim().toLowerCase()
      if (!found.has(id)) found.set(id, state.doc.sliceString(url.from, url.to))
    } })
    definitions.set(tree, values = found)
  }
  return values.get(label.trim().toLowerCase())
}

// A widget after the destination gives the last character of the
// label its own caret position, including when the path is visible.
class ExternalIcon extends WidgetType {
  constructor(readonly url: string) { super() }
  eq(other: ExternalIcon) { return this.url === other.url }
  ignoreEvent() { return false }
  toDOM(view: EditorView) {
    const icon = view.dom.ownerDocument.createElement("span")
    icon.className = "cm-lp-link-icon"
    icon.dataset.lpHref = this.url
    icon.title = this.url
    return icon
  }
}

/** The host decides whether to navigate or search. No URL is loaded by the extension. */
export function links(options: LinkOptions = {}): PreviewFeature {
  return {
    reveal: "never",
    theme: [linkText,
      EditorView.baseTheme({
        ".cm-lp-link-icon": {
          display: "inline", paddingInlineEnd: ".9em", wordBreak: "break-all",
          cursor: "pointer", backgroundColor: "var(--cm-lp-muted,#888)",
          mask: 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\'%3E%3Cpath d=\'M6 4H2v10h10v-4M7 9l7-7m-5 0h5v5\' fill=\'none\' stroke=\'black\' stroke-width=\'1.6\' stroke-linejoin=\'round\' stroke-linecap=\'round\'/%3E%3C/svg%3E") right center / .72em .72em no-repeat',
        },
        ".cm-lp-link": { color: "var(--cm-lp-accent, #7d68d6)", textDecoration: "underline" },
        ".cm-lp-link:not([data-lp-editing]), .cm-lp-tag": { cursor: "pointer" },
        ".cm-lp-link[data-lp-editing]:not(.cm-lp-destination)": { textDecoration: "none" },
        ".cm-lp-tag": { color: "var(--cm-lp-accent, #7d68d6)", backgroundColor: "color-mix(in srgb, var(--cm-lp-interactive,#8a5cf5) 10%, transparent)",
          borderRadius: "1em", padding: ".25em .65em", fontSize: ".875em" },
      }),
      linkGestures((view, event, force) => {
        const target = (event.target as Element).closest<HTMLElement>("[data-lp-url], [data-lp-tag], [data-lp-href]")
        if (!force && (!target || target.hasAttribute("data-lp-editing"))) return
        const icon = target?.dataset.lpHref
        let url = icon ?? target?.dataset.lpUrl, tag = target?.dataset.lpTag
        if (!target && force) {
          const pos = view.posAtCoords(event)
          if (pos == null) return
          const { state } = view
          for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
            if (n.name === "Hashtag") tag = state.doc.sliceString(n.from + 1, n.to)
            if (n.name === "Image" || n.name === "LinkReference") return
            if (n.name === "Link" || n.name === "Autolink" || n.name === "URL") {
              const node = n.name === "URL" ? n : n.getChild("URL")
              if (node) url = destination(state.doc.sliceString(node.from, node.to), n.name !== "Link") ?? undefined
            }
          }
        }
        if (url && options.onOpenLink) return {
          placeCaret: !!icon,
          activate() {
            if (icon && target && force && !event.button)
              view.dispatch({ selection: { anchor: view.posAtDOM(target) } })
            options.onOpenLink!(url, owner(view), event)
          },
        }
        if (tag && options.onTagClick) return { placeCaret: true, activate: () => options.onTagClick!(tag, owner(view), event) }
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
        if (url) ranges.push(linkMark(url, touchesInline(ref, state), true, !!options.onOpenLink).range(ref.from, ref.to))
        return
      }
      if (ref.name !== "Link" && ref.name !== "Autolink") return
      const node = ref.node
      const url = node.getChild("URL")
      const [left, right] = node.getChildren("LinkMark")
      if (!left || !right || left.to >= right.from) return
      const label = node.getChild("LinkLabel")
      const placeholder = !url && (label || right.to < ref.to || state.doc.sliceString(ref.to, ref.to + 1) === "(")
      if (!url && !placeholder) return
      const raw = url ? state.doc.sliceString(url.from, url.to) : label ?
        reference(state, state.doc.sliceString(label.from + 1, label.to - 1) || state.doc.sliceString(left.to, right.from)) : undefined
      const value = raw && destination(raw, ref.name === "Autolink")
      if (!value && !placeholder) return
      const active = touchesInline(ref, state)
      const mark = value ? linkMark(value, active, ref.name === "Autolink", !!options.onOpenLink) : Decoration.mark({ class: "cm-lp-link" })
      ranges.push(mark.range(left.to, right.from))
      if (active || state.doc.lineAt(right.from).to < ref.to) {
        revealLink(ref, ranges)
      } else conceal(ranges, left.from, left.to, right.from, ref.to)
      if (value && ref.name === "Link" && right.to < ref.to)
        ranges.push(Decoration.widget({ widget: new ExternalIcon(value), side: -1 }).range(ref.to))
    },
  }
}

function linkMark(value: string, active: boolean, bare: boolean, draggable: boolean) {
  return Decoration.mark({
    class: "cm-lp-link" + (bare ? " cm-lp-destination" : ""),
    attributes: { "data-lp-url": value, title: value, ...(active ? { "data-lp-editing": "" } : draggable && { draggable: "true", tabindex: "-1" }) },
  })
}
