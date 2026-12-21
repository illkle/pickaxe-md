import { previewMode } from "./index.js"
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import type { MarkdownParser } from "@lezer/markdown"
import { reading } from "./reading-syntax.js"
import { inlineNoteEnd } from "./inline-note.js"
import { Text } from "@codemirror/state"
import { Decoration, EditorView, type Command } from "@codemirror/view"
import type { CoreFeature } from "./core.js"
import { owner } from "./inline-editor.js"
import { linkPreview } from "./link-preview.js"
import { touchesInline } from "./markers.js"

const definition = /^\[\^([^\]\s]*)\]:[ \t]*/
const bodies = new WeakMap<MarkdownParser, MarkdownParser>()
export const footnotes: CoreFeature = {
  inline: true, source: true,
  syntax: {
    defineNodes: ["NoteRef", "InlineNote", "OpenInlineNote", { name: "NoteDefinition", block: true }, "NoteLabel"],
    parseBlock: [{
      name: "NoteDefinition", before: "LinkReference",
      endLeaf(cx, line) { return !line.pos && definition.test(line.text) && !cx.parentType(0).prop(reading) },
      parse(cx, line) {
        const match = definition.exec(line.text.slice(line.pos))
        if (!match) return false
        const start = cx.lineStart + line.pos
        // Definitions start in column zero. An indented reference or
        // one inside a quote/list must not take over as the jump target.
        if (/^(?: {4}| *\t)/.test(line.text) && cx.parentType().name === "Document") return false
        if (line.pos && !cx.parentType(0).prop(reading)) {
          const content = line.text.slice(line.pos)
          cx.addElement(cx.elt("Paragraph", start, start + content.length, cx.parser.parseInline(content, start)))
          cx.nextLine()
          return true
        }
        const body = start + match[0].length
        const label = match[1]
        const styles = /[*_`~\\=]/.test(label) ? cx.parser.parseInline(label, start + 2) : []
        const children = [cx.elt("NoteLabel", start, start + label.length + 4, styles)]
        let end = cx.lineStart + line.text.length
        children.push(...cx.parser.parseInline(line.text.slice(body - cx.lineStart), body))
        while (cx.nextLine() && /^(?: {4}|\t)/.test(line.text)) {
          children.push(...cx.parser.parseInline(line.text, cx.lineStart))
          end = cx.lineStart + line.text.length
        }
        cx.addElement(cx.elt("NoteDefinition", start, end, children))
        return true
      },
    }],
    parseInline: [{
      name: "NoteRef", before: "Link",
      parse(cx, ch, pos) {
        // A footnote immediately after a bracketed phrase is a separate
        // reference, even though standard Markdown accepts it as a label.
        if (ch === 91 && cx.char(pos + 1) !== 94) {
          const label = /^\[([^\[\]\n]+)\](?=\[\^[^\]\s]+\])/.exec(cx.text.slice(pos - cx.offset))
          if (!label) return -1
          const end = pos + label[0].length
          return cx.addElement(cx.elt("Link", pos, end, [
            cx.elt("LinkMark", pos, pos + 1), ...cx.parser.parseInline(label[1], pos + 1),
            cx.elt("LinkMark", end - 1, end),
          ]))
        }
        if (ch === 91) {
          const ref = /^\[\^[^\]\s]*\]/.exec(cx.text.slice(pos - cx.offset))
          if (ref) return cx.addElement(cx.elt("NoteRef", pos, pos + ref[0].length))
        }
        return -1
      },
    }, {
      name: "InlineNote", before: "Link",
      parse(cx, ch, pos) {
        if (ch !== 94 || cx.char(pos + 1) !== 91) return -1
        const end = inlineNoteEnd(cx, pos)
        const newline = end == null ? cx.text.indexOf("\n", pos - cx.offset) : -1
        const to = end ?? (newline < 0 ? cx.end : newline + cx.offset)
        // Another ^[ inside the body is literal. Parse all other inline
        // syntax normally, without recursively opening nested notes.
        let parser = bodies.get(cx.parser)
        if (!parser) bodies.set(cx.parser, parser = cx.parser.configure({ remove: ["InlineNote"] }))
        const children = parser.parseInline(cx.slice(pos + 2, to), pos + 2)
        // The opening bracket is not a word boundary for a tag.
        if (children[0]?.from === pos + 2 && parser.nodeSet.types[children[0].type].name === "Hashtag")
          children.shift()
        return cx.addElement(cx.elt(end == null ? "OpenInlineNote" : "InlineNote", pos, to + Number(end != null), children))
      },
    }],
  },
  reveal: "never",
  theme: [
    linkPreview((view, target) => {
      const id = target.dataset.lpNote?.toLowerCase()
      if (!id || target.dataset.definition) return
      return { requireModifier: true, load() {
        const { state } = owner(view)
        let text: string | undefined
        syntaxTree(state).iterate({ enter(n) {
          if (text != null) return false
          if (n.name !== "NoteDefinition") return
          const label = n.node.getChild("NoteLabel")
          if (label && state.sliceDoc(label.from + 2, label.to).split("]")[0].toLowerCase() === id)
            text = state.doc.sliceString(label.to, n.to).replace(/^[ \t]+/, "").replace(/\n(?:\t| {4})/g, "\n")
          return false
        } })
        return text
      } }
    }),
    EditorView.baseTheme({
      ".cm-lp-note": { verticalAlign: "text-top", fontSize: ".8em", cursor: "pointer" },
      ".cm-lp-note .cm-lp-tag": { fontSize: "inherit" },
      ".cm-lp-note[data-lp-note]": { color: "var(--cm-lp-muted,#888)" },
      ".cm-lp-definition .cm-lp-note": { verticalAlign: "baseline" },
      ".cm-lp-definition .cm-lp-note:hover": { textDecoration: "underline" },
      ".cm-line.cm-lp-definition": { fontSize: ".875em" },
      ".cm-lp-note-indent": { display: "inline-block", minWidth: "2.25em", textIndent: "0" },
      ".cm-lp-definition.cm-lp-continuation": { position: "relative" },
      ".cm-lp-continuation::before": { content: "''", position: "absolute", insetBlock: "0",
        insetInlineStart: "calc(6px + .94em)", width: "1px", background: "#8884", pointerEvents: "none" },
    }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const target = (event.target as Element).closest<HTMLElement>("[data-lp-note]")
        if (!target || event.shiftKey || event.altKey || event.button > 1) return false
        const modified = event.metaKey || event.ctrlKey || event.button === 1
        if (!modified && (!target.dataset.definition || target.hasAttribute("data-lp-editing"))) return false
        const parent = owner(view)
        const type = target.dataset.definition ? "NoteRef" : "NoteLabel"
        let anchor: number | undefined
        const tree = ensureSyntaxTree(parent.state, parent.state.doc.length, Infinity) ?? syntaxTree(parent.state)
        tree.iterate({ enter(n) {
          if (n.name === type && anchor == null &&
            parent.state.sliceDoc(n.from, n.to).split("]")[0].slice(2).toLowerCase() === target.dataset.lpNote!.toLowerCase()) anchor = n.from
        } })
        if (anchor == null) return false
        parent.dispatch({ selection: { anchor }, scrollIntoView: true })
        if (parent !== view) parent.focus()
        return true
      },
    }),
  ],
  decorate(n, state, ranges) {
    if (n.name === "NoteDefinition") {
      const first = state.doc.lineAt(n.from).number, last = state.doc.lineAt(n.to).number
      for (let i = first; i <= last; i++) {
        const line = state.doc.line(i)
        const cls = i === first ? "cm-lp-definition" : "cm-lp-definition cm-lp-continuation"
        ranges.push(Decoration.line({ class: cls }).range(line.from))
        if (i !== first) {
          const indent = line.text.startsWith("\t") ? 1 : 4
          ranges.push(Decoration.mark({ class: "cm-lp-note-indent" }).range(line.from, line.from + indent))
        }
      }
      return
    }
    if (!["NoteLabel", "NoteRef", "InlineNote", "OpenInlineNote"].includes(n.name)) return
    const label = n.name === "NoteLabel"
    const end = n.to
    const active = previewMode(state) === "source" || touchesInline(n, state)
    const attributes: Record<string, string> = {}
    if (label || n.name === "NoteRef") {
      attributes["data-lp-note"] = state.sliceDoc(n.from, n.to).split("]")[0].slice(2)
      if (label) attributes["data-definition"] = "true"
      if (active) attributes["data-lp-editing"] = ""
    }
    ranges.push(Decoration.mark({ class: "cm-lp-note", attributes }).range(n.from, end))
    if (!label || active) {
      const marker = Decoration.mark({ class: "cm-lp-mark" })
      ranges.push(marker.range(n.from, n.from + 2))
      if (n.name !== "OpenInlineNote") ranges.push(marker.range(end - (label ? 2 : 1), end))
    } else {
      const close = n.from + 2 + attributes["data-lp-note"].length
      const hidden = Decoration.replace({ previewLabel: true })
      ranges.push(hidden.range(n.from, n.from + 2), hidden.range(close, end))
    }
  },
}

/** Insert a reference at the start of the selection. Number definitions
 * in this note, leaving existing references and the selected text intact. */
export const insertFootnote: Command = view => {
  const { state } = view
  if (state.readOnly || view.composing) return false
  let highest = 0
  syntaxTree(state).iterate({ enter(node) {
    if (node.name !== "NoteLabel") return
    const id = /^\[\^(\d{1,15})\]/.exec(state.doc.sliceString(node.from, node.to))
    if (id) highest = Math.max(highest, Number(id[1]))
  } })
  // The parser may not have reached the last definitions in a large note.
  const parsed = syntaxTree(state).length
  if (parsed < state.doc.length) {
    for (const text of state.doc.iterLines(state.doc.lineAt(parsed).number)) {
      const match = /^\[\^(\d{1,15})\]:/.exec(text)
      if (match) highest = Math.max(highest, Number(match[1]))
    }
  }
  const ref = "[^" + (highest + 1) + "]"
  const { from, to } = state.selection.main
  const length = state.doc.length
  const end = state.doc.sliceString(Math.max(to, length - 2))
  const blank = end.endsWith("\n\n") ? [] : end.endsWith("\n") ? [""] : ["", ""]
  view.dispatch({ changes: [{ from, insert: ref }, { from: length, insert: Text.of([...blank, ref + ": ", ""]) }],
    selection: { anchor: from + ref.length }, userEvent: "input.footnote", scrollIntoView: true })
  return true
}
