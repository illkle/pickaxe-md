import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { owner } from "./inline-editor.js"
import { syntaxTree } from "@codemirror/language"
import { definitionContinuation, lastDefinitionLine } from "./definition.js"
import { definitionTarget, reference } from "./link-reference.js"
import type { SyntaxNode } from "@lezer/common"
import { previewMode, previewRanges, type PreviewFeature } from "./index.js"
import { conceal, dragTargets, externalDestination as destination, linkGestures, linkOpeners, linkText, revealLink, touchesInline } from "./markers.js"

export interface LinkOptions {
  onOpenLink?: (url: string, view: EditorView, event: MouseEvent) => void
  onTagClick?: (tag: string, view: EditorView, event: MouseEvent) => void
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
    theme: [linkText, options.onOpenLink ? dragTargets.of("external") : [],
      options.onOpenLink ? linkOpeners.of((view, kind, value) =>
        kind === "external" ? event => options.onOpenLink!(value, owner(view), event) : undefined) : [],
      EditorView.baseTheme({
        ".cm-line.cm-lp-link-definition": { fontSize: ".875em" },
        ".cm-lp-link-id": { position: "relative", top: "-.3em", fontSize: ".8em", color: "var(--cm-lp-muted,#888)" },
        ".cm-lp-link-title": { color: "var(--cm-lp-muted,#888)" },
        ".cm-lp-link-icon": {
          display: "inline", paddingInlineEnd: ".9em", wordBreak: "break-all",
          cursor: "pointer", backgroundColor: "var(--cm-lp-muted,#888)",
          mask: 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\'%3E%3Cpath d=\'M6 4H2v10h10v-4M7 9l7-7m-5 0h5v5\' fill=\'none\' stroke=\'black\' stroke-width=\'1.6\' stroke-linejoin=\'round\' stroke-linecap=\'round\'/%3E%3C/svg%3E") right center / .72em .72em no-repeat',
        },
        ".cm-lp-link": { color: "var(--cm-lp-accent, #7d68d6)", textDecoration: "underline" },
        ".cm-lp-link:not([data-lp-editing]), .cm-lp-tag": { cursor: "pointer" },
        ".cm-lp-link[data-lp-editing]:not(.cm-lp-destination)": { textDecoration: "none" },
        ".cm-lp-tag": { color: "var(--cm-lp-accent, #7d68d6)", backgroundColor: "color-mix(in srgb, var(--cm-lp-interactive,#8a5cf5) 10%, transparent)",
          borderRadius: "2em", padding: ".25em .65em", fontSize: ".875em" },
        ".cm-lp-strong .cm-lp-tag, .cm-lp-highlight .cm-lp-tag": { color: "inherit" },
        ".cm-lp-em .cm-lp-tag-end": { fontStyle: "normal" },
        ".cm-lp-highlight .cm-lp-tag": { backgroundColor: "transparent" },
        ".cm-lp-tag-start": { borderStartEndRadius: "0", borderEndEndRadius: "0", paddingInlineEnd: "0" },
        ".cm-lp-tag-end": { borderStartStartRadius: "0", borderEndStartRadius: "0", paddingInlineStart: "0" },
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
            if (n.name === "Image") return
            if (n.name === "LinkReference") break
            if (n.name === "Link" || n.name === "Autolink" || n.name === "URL") {
              const node = n.name === "URL" ? n : n.getChild("URL")
              if (node) {
                const kind = n.name === "Link" ? "link" : node.parent?.name === "LinkReference" ? "definition" : "auto"
                url = destination(state.doc.sliceString(node.from, node.to), kind) ?? undefined
              }
              else if (n.name === "Link") {
                const label = n.getChild("LinkLabel")
                if (label) {
                  const raw = reference(state, state.sliceDoc(label.from + 1, label.to - 1) || state.sliceDoc(n.from + 1, label.from - 1))
                  if (raw) url = destination(raw, "link") ?? undefined
                }
              }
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
      const source = previewMode(state) === "source"
      if (ref.name === "LinkReference") {
        const label = ref.node.getChild("LinkLabel")
        if (!label) return
        const from = label.from, end = label.to + 1
        const line = state.doc.lineAt(from)
        const active = source || previewRanges(state).some(r => r.from <= end && r.to >= from)
        if (from === line.from && state.sliceDoc(from, from + 2) !== "[^") {
          const style = Decoration.line({ class: "cm-lp-link-definition" })
          for (let i = line.number, last = lastDefinitionLine(state.doc, ref.to); i <= last; i++) {
            const row = state.doc.line(i)
            if (i !== line.number && !definitionContinuation.test(row.text)) break
            ranges.push(style.range(row.from))
          }
          ranges.push(Decoration.mark({ class: "cm-lp-link-id" }).range(from, end))
        } else {
          ranges.push(Decoration.mark({ class: "cm-lp-link-label" }).range(from, end))
        }
        if (active) {
          const mark = Decoration.mark({ class: "cm-lp-mark" })
          ranges.push(mark.range(from, from + 1), mark.range(label.to - 1, end))
        } else {
          const hidden = Decoration.replace({ previewLabel: true })
          ranges.push(hidden.range(from, from + 1), hidden.range(label.to - 1, end))
        }
        const title = ref.node.getChild("LinkTitle")
        if (title) ranges.push(Decoration.mark({ class: "cm-lp-link-title" }).range(title.from, title.to))
        return
      }
      if (source && ref.name !== "URL") return
      if (ref.name === "Hashtag") {
        const attributes = { "data-lp-tag": state.doc.sliceString(ref.from + 1, ref.to) }
        const parent = ref.node.parent?.name ?? ""
        const embedded = /^(FormattingRun|StrongEmphasis|Emphasis|Highlight|Strikethrough|InlineNote|Open(?:InlineNote|Strong|Italic|Highlight|Strike))$/.test(parent)
        if (embedded || /^ATXHeading/.test(parent)) {
          if (embedded && !touchesInline(ref, state))
            ranges.push(Decoration.replace({ previewLabel: true }).range(ref.from, ref.from + 1))
          else ranges.push(Decoration.mark({ class: "cm-lp-tag cm-lp-tag-start", attributes }).range(ref.from, ref.from + 1))
          ranges.push(Decoration.mark({ class: "cm-lp-tag cm-lp-tag-end", attributes }).range(ref.from + 1, ref.to))
        } else ranges.push(Decoration.mark({ class: "cm-lp-tag", attributes }).range(ref.from, ref.to))
        return
      }
      if (ref.name === "URL") {
        const parent = ref.node.parent?.name
        if (parent && ["Link", "Image", "Autolink"].includes(parent)) return
        let active = source || touchesInline(ref, state)
        const definition = ref.node.parent
        if (definition?.name === "LinkReference") {
          const target = definitionTarget(state, definition)
          if (target && !target.standalone && target.from === ref.from && target.to <= state.doc.lineAt(target.from).to) {
            active ||= previewRanges(state).some(r => r.from <= target.to && r.to >= target.from)
            if (!active) {
              ranges.push(Decoration.replace({ previewSuffix: true, definition: true }).range(target.from, target.to))
              return
            }
          }
        }
        const raw = state.doc.sliceString(ref.from, ref.to)
        const url = destination(raw, parent === "LinkReference" ? "definition" : "auto")
        if (url) {
          const trim = Number(raw.startsWith("<") && raw.endsWith(">"))
          if (trim) {
            if (active) {
              const bracket = Decoration.mark({ class: "cm-lp-mark" })
              ranges.push(bracket.range(ref.from, ref.from + 1), bracket.range(ref.to - 1, ref.to))
            } else conceal(ranges, ref.from, ref.from + 1, ref.to - 1, ref.to)
          }
          const end = active && trim && raw.includes(" ") ? ref.from + raw.indexOf(" ") : ref.to - trim
          ranges.push(linkMark(url, active, true, !!options.onOpenLink).range(ref.from + trim, end))
          if (end < ref.to - trim) ranges.push(Decoration.mark({ class: "cm-lp-link-label" }).range(end, ref.to - trim))
        } else if (parent !== "LinkReference") {
          // Other URI schemes get the same typography without a target
          // for clicks, context actions or dragging.
          ranges.push(Decoration.mark({ class: "cm-lp-destination" }).range(ref.from, ref.to))
        }
        return
      }
      if (ref.name === "OpenLink") {
        ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(ref.from, ref.from + 1))
        if (ref.from + 1 < ref.to)
          ranges.push(Decoration.mark({ class: "cm-lp-link-label" }).range(ref.from + 1, ref.to))
        return
      }
      if (ref.name !== "Link" && ref.name !== "Autolink") return
      const node = ref.node
      const url = node.getChild("URL")
      const [left, right] = node.getChildren("LinkMark")
      if (!left || !right) return
      const row = state.doc.lineAt(node.from)
      if (left.to === right.from) {
        // Keep [] available to click even when there is no label.
        if (right.to < ref.to && ref.to <= row.to && !touchesInline(ref, state)) {
          ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(left.from, right.to),
            Decoration.replace({ previewSuffix: true }).range(right.to, ref.to))
        } else revealLink(ref, ranges)
        return
      }
      if (row.to < node.to) {
        // With a custom Markdown parser a multiline link can reach the
        // renderer. Only a complete label on the first line can collapse.
        if (right.to <= row.to && !previewRanges(state).some(r => r.from <= right.to && r.to >= left.from)) {
          ranges.push(Decoration.mark({ class: "cm-lp-link" }).range(left.to, right.from))
          conceal(ranges, left.from, left.to, right.from, right.to)
        }
        return
      }
      const label = node.getChild("LinkLabel")
      const note = node.nextSibling
      const placeholder = !url && (label || right.to < ref.to || (note?.name === "NoteRef" || note?.name === "OpenLink") && note.from === ref.to || /^(?:[:(]| \[)/.test(state.doc.sliceString(ref.to, ref.to + 2)))
      if (!url && !placeholder) {
        if (ref.name !== "Link") return
        const line = state.doc.lineAt(ref.from)
        if (state.doc.sliceString(left.to, left.to + 1) === "!" && /^(?:[ \t]*> ?)+$/.test(line.text.slice(0, ref.from - line.from))) return
        // A single bracketed label stays visible even without a definition.
        revealLink(ref, ranges)
        ranges.push(Decoration.mark({ class: "cm-lp-link-label" }).range(left.to, right.from))
        return
      }
      const raw = url ? state.doc.sliceString(url.from, url.to) : label ?
        reference(state, state.doc.sliceString(label.from + 1, label.to - 1) || state.doc.sliceString(left.to, right.from)) : undefined
      const value = raw && destination(raw, ref.name === "Autolink" ? "auto" : "link")
      if (!value && !placeholder && ref.name !== "Autolink") return
      const active = touchesInline(ref, state)
      const mark = value ? linkMark(value, active, ref.name === "Autolink", !!options.onOpenLink) : Decoration.mark({ class: active ? "cm-lp-link-label" : "cm-lp-link" })
      ranges.push(mark.range(left.to, right.from))
      if (active || state.doc.lineAt(right.from).to < ref.to) {
        revealLink(ref, ranges)
      } else conceal(ranges, left.from, left.to, right.from, ref.to)
      if (value && url && ref.name === "Link" && right.to < ref.to)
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
