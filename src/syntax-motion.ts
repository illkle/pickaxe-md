import { syntaxTree } from "@codemirror/language"
import { EditorSelection, type EditorState } from "@codemirror/state"
import { Direction, type Command, type KeyBinding } from "@codemirror/view"
import type { Tree } from "@lezer/common"
import { highlightColor } from "./colors.js"
import { codePrefix } from "./inline-tokens.js"
import { definitionTarget } from "./link-reference.js"
import { literalInline } from "./inline-literals.js"

// The syntax shortcut walks formatted runs, including punctuation, and
// skips plain prose. Lezer also emits structural nodes for every paragraph.
// Project the styled spans onto ordered token edges once per syntax tree.
type Token = { from: number, to: number }
const tokens = new WeakMap<Tree, Token[]>()
const span = /^(?:Emphasis|FormattingRun|StrongEmphasis|Highlight|Strikethrough|InlineCode|Open\w+|Link|Autolink|Image|BlockId|HorizontalRule)$/

function stops(state: EditorState) {
  const tree = syntaxTree(state)
  const cached = tokens.get(tree)
  if (cached) return cached
  const delta = new Map<number, number>()
  const edge = (at: number, change = 0) => delta.set(at, (delta.get(at) ?? 0) + change)
  const add = (from: number, to: number) => {
    if (to > from) { edge(from, 1); edge(to, -1) }
  }
  const lines = (from: number, to: number, trim = false) => {
    const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number
    for (let i = first; i <= last; i++) {
      const row = state.doc.line(i)
      const offset = trim && i !== first ? /^[ \t]*/.exec(row.text)![0].length : 0
      add(Math.max(row.from + offset, from), Math.min(row.to, to))
    }
  }
  const text = (from: number, to: number) => state.doc.sliceString(from, to)
  let prefixEnd = -1, emphasisEnd = -1
  const merged = new Set<number>()
  tree.iterate({ enter(n) {
    const { name, from, to } = n
    if (from < prefixEnd && to <= prefixEnd) return false
    if (literalInline(n.node)) return false
    if (name === "OpenInlineNote") {
      add(from, to)
      edge(from + 2)
    } else if (span.test(name)) {
      // Formatting that continues on the next line starts a new token
      // after the indentation, even when Lezer gives us one inline node.
      if (state.doc.lineAt(from).to < to) lines(from, to, true)
      else add(from, to)
    } else if (/^(ATX|Setext)Heading\d$/.test(name)) {
      if (!name.startsWith("ATX") || !/^#+\t/.test(text(from, Math.min(to, from + 7)))) lines(from, to)
    } else if (name === "FencedCode") {
      lines(from, to)
      return false
    } else if (name === "CodeBlock") {
      const first = state.doc.lineAt(from)
      const content = Math.max(from, first.from + /^[ \t]*/.exec(first.text)![0].length)
      const prefix = codePrefix(first.text.slice(content - first.from))
      if (prefix) edge(content + prefix.length)
      const last = state.doc.lineAt(to).number
      for (let i = first.number; i <= last; i++) {
        const row = state.doc.line(i)
        if (i !== first.number) edge(row.from + /^[ \t]*/.exec(row.text)![0].length)
        add(Math.max(content, row.from), Math.min(to, row.to))
      }
      // A leading wiki or comment opener also gives the first text
      // after the block separator its own syntax stop. Don't make that
      // unrelated text a link or change its appearance.
      if (prefix?.marker === "[[" || prefix?.marker === "![[" || prefix?.marker === "%%") {
        for (let i = last + 2; i <= state.doc.lines; i++) {
          const row = state.doc.line(i)
          if (!row.text.trim()) continue
          add(row.from, row.to)
          break
        }
      }
      return false
    } else if (name === "ListMark" || name === "QuoteMark" || name === "HeaderMark") {
      const row = state.doc.lineAt(from)
      if (name === "ListMark" && /^\s*>/.test(row.text)) return
      const tail = row.text.slice(to - row.from)
      if (name === "HeaderMark" && tail.startsWith("\t")) return
      add(row.from, row.to)
      const spaces = / {2,}$/.exec(row.text)
      if (spaces) edge(row.from + spaces.index)
      const suffix = name === "QuoteMark" ? /^[ \t]*(?:\[![\w-]+\][+-]?[ \t]*)?/.exec(tail) :
        name === "HeaderMark" ? /^[ \t]?/.exec(tail) : /^[ \t]*/.exec(tail)
      prefixEnd = to + (suffix?.[0].length ?? 0)
      add(from, prefixEnd)
    } else if (name === "EmphasisMark") {
      // The adjacent * and ** of a triple emphasis run are one stop.
      if (emphasisEnd === from && text(from - 1, from) === text(from, from + 1)) merged.add(from)
      emphasisEnd = to
      add(from, to)
    } else if (name === "HighlightMark" || name === "ColorMark") {
      const color = name === "ColorMark" || from === n.node.parent?.from ? highlightColor(text(to, to + 2)).symbol : ""
      add(from, to + color.length)
    } else if (name === "URL" || name === "LinkTitle") {
      const parent = n.node.parent?.name
      if (parent === "LinkReference") {
        const target = definitionTarget(state, n.node.parent!)
        if (target && !target.standalone) {
          if (name === "URL") add(target.from, target.to)
          else if (state.doc.lineAt(target.from).to < from) add(from, to)
          return false
        }
        // A filename in a standalone definition behaves like plain prose.
        if (target && !target.address) {
          if (name === "URL" && target.raw.startsWith("#")) { add(from, to); edge(from + 1) }
          if (name === "URL" && target.raw.startsWith("<")) { add(from, to); edge(from + 1); edge(to - 1) }
          return false
        }
      }
      if (parent !== "Link" && parent !== "Image") add(from, to)
    } else if (name === "LinkLabel") {
      add(from, to + Number(n.node.parent?.name === "LinkReference"))
      if (from + 2 < to) { edge(from + 1); edge(to - 1) }
    } else if (name === "TaskMarker") {
      add(from, to)
      if (/^\s*>/.test(state.doc.lineAt(from).text)) { edge(from + 1); edge(to - 1) }
    } else if (name === "TableDelimiter") {
      for (const match of text(from, to).matchAll(/\|/g)) add(from + match.index, from + match.index + 1)
    } else if (name.endsWith("Mark")) {
      if (name === "LinkMark" && n.node.parent?.name === "LinkReference") return
      add(from, to)
      if (name === "LinkMark") {
        if (text(from, to) === "![") edge(from + 1)
        if (from > 0 && n.node.prevSibling?.name === name && /^(?:\[\]|\(\))$/.test(text(from - 1, to))) merged.add(from)
      }
    } else if (name === "Hashtag" || name === "Escape") {
      add(from, to)
      edge(from + 1)
    } else if (name === "WikiLink" || name === "ImageEmbed") {
      add(from, to)
      edge(from + (name === "WikiLink" ? 2 : 3))
      edge(to - 2)
      const pipe = text(from, to).indexOf("|")
      if (pipe > 0) {
        if (text(from + pipe - 1, from + pipe) === "\\") edge(from + pipe - 1)
        add(from + pipe, from + pipe + 1)
      }
    } else if (name === "NoteRef" || name === "NoteLabel" || name === "InlineNote") {
      const end = name === "NoteLabel" ? from + text(from, to).trimEnd().length : to
      add(from, end)
      edge(from + 2)
      edge(end - (name === "NoteLabel" ? 2 : 1))
    } else if (name === "NoteDefinition") {
      // Only the label and indentation have a style. Plain prose at the
      // end of the definition is reached from within the same line.
      for (let i = state.doc.lineAt(from).number + 1, last = state.doc.lineAt(to).number; i <= last; i++) {
        const row = state.doc.line(i)
        add(row.from, row.from + (row.text.match(/^\s+/)?.[0].length ?? 0))
      }
    } else if (name === "InlineComment" || name === "BlockComment") {
      lines(from, to)
      edge(from + 2)
      if (text(to - 2, to) === "%%") edge(to - 2)
    } else if (name === "HTMLBlock" || name === "HTMLTag") {
      for (const m of text(from, to).matchAll(/<\/?[a-z][^>]*>/gi)) {
        const pos = from + m.index
        for (const token of m[0].matchAll(/<\/?|\/?>|[^\s="'<>/]+|"[^"]*"|'[^']*'/g))
          add(pos + token.index, pos + token.index + token[0].length)
      }
    }
  } })
  let depth = 0, last = 0
  const result: Token[] = []
  for (const pos of Array.from(delta.keys()).sort((a,b) => a - b)) {
    if (!merged.has(pos)) {
      if (depth && (pos - last > 2 || !/^[\s,.:;]*$/.test(text(last, pos)))) result.push({ from: last, to: pos })
      last = pos
    }
    depth += delta.get(pos)!
  }
  tokens.set(tree, result)
  return result
}

function jump(right: boolean, extend: boolean): Command {
  return view => {
    if (view.composing) return false
    const { state } = view, parts = stops(state)
    const ranges = state.selection.ranges.map(r => {
      const forward = right === (view.textDirectionAt(r.head) === Direction.LTR)
      let low = 0, high = parts.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (forward ? parts[mid].to <= r.head : parts[mid].from < r.head) low = mid + 1
        else high = mid
      }
      let head = forward ? parts[low]?.to ?? state.doc.length : parts[low - 1]?.from ?? 0
      const line = state.doc.lineAt(r.head)
      // Within a sparse block, reach its edge before jumping out.
      if (forward && r.head < line.to && head > line.to || !forward && r.head > line.from && head < line.from) {
        for (let n = syntaxTree(state).resolve(line.to, -1); n.parent; n = n.parent) {
          if (n.name === "NoteDefinition" || n.name === "ListItem" || n.name === "LinkReference" && n.from === line.from ||
            forward && /^ATXHeading/.test(n.name) && /^#{1,6}(?: |$)/.test(line.text)) {
            head = forward ? line.to : line.from
            break
          }
        }
      }
      return extend ? EditorSelection.range(r.anchor, head) : EditorSelection.cursor(head, forward ? -1 : 1)
    })
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex),
      userEvent: "select", scrollIntoView: true })
    return true
  }
}

export const syntaxMovement: readonly KeyBinding[] = [
  { key: "Alt-ArrowLeft", mac: "Ctrl-ArrowLeft", run: jump(false, false), shift: jump(false, true) },
  { key: "Alt-ArrowRight", mac: "Ctrl-ArrowRight", run: jump(true, false), shift: jump(true, true) },
]
