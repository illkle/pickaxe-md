import { syntaxTree } from "@codemirror/language"
import { EditorSelection, type ChangeSet, type EditorState, type SelectionRange, type Text } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { selectionStyles } from "./format-state.js"
import { formattingSpans } from "./inline-runs.js"
import { isLiteral } from "./index.js"
import { literalInline, styledParts } from "./inline-literals.js"
import { clearFormatting, lineContent, toggleComments, toggleHighlights } from "./format-ranges.js"
import { highlightColor, palette } from "./colors.js"

export const formatLabels = {
  bold: "Bold", italic: "Italic", strikethrough: "Strikethrough", highlight: "Highlight",
  highlightDefault: "Default", highlightRed: "Red", highlightOrange: "Orange", highlightYellow: "Yellow",
  highlightGreen: "Green", highlightBlue: "Blue", highlightPurple: "Purple",
  code: "Code", comment: "Comment", clearFormatting: "Clear formatting",
}
export type FormatCommand = keyof typeof formatLabels

export function isFormat(command: string): command is FormatCommand {
  return Object.hasOwn(formatLabels, command)
}

const marks: Record<string, string> = {
  StrongEmphasis: "**", Emphasis: "*", Strikethrough: "~~", InlineCode: "`", InlineComment: "%%", Highlight: "==",
}

export function marker(command: FormatCommand) {
  switch (command) {
    case "bold": return "**"
    case "italic": return "*"
    case "strikethrough": return "~~"
    case "code": return "`"
    case "comment": return "%%"
    case "clearFormatting": return ""
    default: return "=="
  }
}

export function colorPrefix(command: FormatCommand) {
  return palette.find(item => command === "highlight" + item.label)?.symbol ?? ""
}

// Work from matched parser nodes. A command must leave punctuation in
// destinations, escaped text, unrecognized syntax and code contents alone.
export function stripFormatting(node: SyntaxNode, text: string, command: FormatCommand, offset = 0) {
  const match = marker(command)
  let result = "", start = 0, whole = false
  const visit = (n: SyntaxNode) => {
    const mark = marks[n.name]
    const strip = mark && (!match || match === mark) && !literalInline(n)
    let size = mark?.length
    if (strip) {
      if (mark === "`") size = n.firstChild!.to - n.firstChild!.from
      const from = n.from - offset
      result += text.slice(start, from)
      start = from + size
      const color = mark === "==" ? highlightColor(text.slice(start, start + 2)) : null
      if (color?.symbol) start += 2
      if (from === 0 && n.to - offset === text.length) whole = true
    }
    for (let child = n.firstChild; child; child = child.nextSibling) visit(child)
    if (strip) {
      result += text.slice(start, n.to - offset - size)
      start = n.to - offset
    }
  }
  visit(node)
  return { text: result + text.slice(start), whole }
}

export function surround(text: string, command: FormatCommand) {
  let mark = marker(command)
  if (mark === "`" && text.includes("`")) {
    let size = 1
    for (const match of text.matchAll(/`+/g)) size = Math.max(size, match[0].length + 1)
    mark = "`".repeat(size)
    if (text.startsWith("`") || text.endsWith("`")) text = " " + text + " "
  }
  return mark + colorPrefix(command) + text + mark
}

// Apply formatting only to text on each line. Keep Markdown block prefixes
// outside the pair, and keep the original direction of every selection.
interface Span { from: number, start: number, end: number, to: number, width: number, open: boolean }

function spans(state: EditorState, from: number, to: number, mark: string) {
  const found: Span[] = []
  syntaxTree(state).iterate({ from: Math.max(0, from - 1), to: to + 1, enter(node) {
    if (isLiteral(state, node.from, node.to)) return false
    if (node.name === "FormattingRun") {
      for (const part of formattingSpans(node.node)) {
        if (marker(part.kind) === mark && part.from <= to && part.to >= from) found.push({ ...part, width: mark.length })
      }
      return
    }
    const open = node.name.startsWith("Open")
    const delim = open ? ({ OpenItalic: "*", OpenStrong: "**", OpenStrike: "~~",
      OpenHighlight: "==", OpenCode: "`" } as Record<string, string>)[node.name] : marks[node.name]
    if (!delim || (mark && delim !== mark) || literalInline(node.node)) return
    const width = delim.length
    if (delim === "`" && state.doc.lineAt(node.from).to < node.to) {
      // Multi-line inline code is styled continuously, but its command
      // acts on one row at a time. Middle rows have no marker to erase.
      const first = state.doc.lineAt(Math.max(node.from, from)).number
      const last = state.doc.lineAt(Math.min(node.to, to)).number
      for (let i = first; i <= last; i++) {
        const row = state.doc.line(i)
        const closing = !open && node.to <= row.to
        found.push({ from: Math.max(row.from, node.from), start: Math.max(row.from, node.node.firstChild!.to),
          end: closing ? node.node.lastChild!.from : row.to, to: Math.min(row.to, node.to), width, open: !closing })
      }
      return
    }
    let a = node.from, b = node.to, size = delim === "`" ? node.node.firstChild!.to - node.from : width
    if (delim === "*" || delim === "**") {
      // A triple run has one visible boundary for both emphasis commands.
      const parent = node.node.parent, inner = node.node.getChild("StrongEmphasis")
      if (parent?.name === "Emphasis" && a === parent.from + 1 && b === parent.to - 1) {
        a--; b++; size = 3
      } else if (node.name === "Emphasis" && inner?.from === a + 1 && inner.to === b - 1) {
        size = 3
      }
    }
    const start = a + size
    const color = delim === "==" ? highlightColor(state.doc.sliceString(start, start + 2)) : null
    if (a > to || b < from) return
    found.push({ from: a, start: start + (color?.symbol ? 2 : 0), end: open ? b : b - size, to: b, width, open })
  } })
  if (mark === "`" || !found.length) return found
  const result: Span[] = []
  for (const span of found) styledParts(state, span.from, span.to, (a, b) => {
    if (a > to || b < from) return
    if (a > span.from) {
      // A standalone space before the next Markdown token belongs
      // to neither run. A space in a plain text token stays with it.
      const leading = /^[ \t]+/.exec(state.sliceDoc(a,b))?.[0].length
      if (leading && (a + leading === b || syntaxTree(state).resolve(a + leading, 1).from === a + leading))
        a += leading
    }
    if (a < b && a <= to) result.push({ ...span, from: a, start: Math.max(a, span.start),
      end: Math.min(b, span.end), to: b, open: span.open || b < span.to })
  })
  return result
}

function trim(state: EditorState, from: number, to: number) {
  const text = state.doc.sliceString(from, to)
  const left = from + (text.length - text.trimStart().length)
  return { from: left, to: Math.max(left, from + text.trimEnd().length) }
}

export function formatInline(view: EditorView, command: FormatCommand) {
  const { state } = view
  if (state.readOnly || view.composing) return false
  if (command === "clearFormatting") return clearFormatting(view)
  if (command === "comment") return toggleComments(view)
  if (command.startsWith("highlight")) return toggleHighlights(view, command === "highlight" ? undefined : colorPrefix(command))
  const mark = marker(command)
  const edits = new Map<string, { from: number, to: number, insert: string }>()
  const partial = new Set<number>()
  let after: Text | undefined
  function add(from: number, to: number, insert = "") {
    if (!insert && to === from + 2) partial.add(from + 1)
    edits.set(from + "/" + to + "/" + insert, { from, to, insert })
  }
  function remove(span: Span, from = span.from, to = span.to) {
    if (span.from < span.start && span.from <= to && span.start >= from) add(span.from, span.from + span.width)
    if (!span.open && span.end <= to && span.to >= from) add(span.end, span.end + span.width)
  }
  // A single command has one direction. For mixed selections the first
  // range determines whether to apply or remove this style.
  const removeOnly = selectionStyles(state, state.selection.ranges[0]).has(command)
  const plan = (range: SelectionRange) => {
    const { from, to } = trim(state, range.from, range.to)
    const cursor = (pos: number) => (changes: ChangeSet) => EditorSelection.cursor(changes.mapPos(pos, -1))
    const mapped = (a: number, b: number) => (changes: ChangeSet) => {
      // A boundary inside a double marker still has one column within
      // the token. Preserve it when possible without leaving the document
      // or splitting a surrogate pair in the resulting text.
      const offset = (at: number, side: -1 | 1) => {
        const pos = changes.mapPos(at, side)
        if (!partial.has(at) || pos === changes.newLength) return pos
        const pair = (after ??= changes.apply(state.doc)).sliceString(pos, pos + 2)
        return /^[\ud800-\udbff][\udc00-\udfff]/.test(pair) ? pos : pos + 1
      }
      const start = offset(a, 1), end = offset(b, -1)
      return range.head < range.anchor ? EditorSelection.range(end, start) : EditorSelection.range(start, end)
    }
    if (command === "code" && state.doc.lineAt(from).to >= to) {
      const line = state.doc.lineAt(from)
      const node = syntaxTree(state).resolve(line.from + /^\s*/.exec(line.text)![0].length, 1)
      if (node.name === "CodeBlock" || node.parent?.name === "CodeBlock") return range.empty ? cursor(from) : mapped(from, to)
    }
    const matches = spans(state, from, to, mark)
    if (removeOnly && !(command === "code" && !matches.length && state.doc.lineAt(from).to < to)) {
      // Remove one layer in the run at the start of the selection. A
      // matching closing delimiter at the caret is a request to exit it.
      const enclosing = matches.find(n => n.from <= from && from < n.to) ??
        matches.find(n => n.to === from)
      const next = state.doc.sliceString(from, from + mark.length)
      if (range.empty && (next === mark || mark.startsWith("*") && next === "_".repeat(mark.length)))
        return cursor(from + mark.length)
      if (enclosing) remove(enclosing)
      else for (const n of matches) remove(n, from, to)
      return range.empty ? cursor(from) : mapped(from, Math.min(to, enclosing?.to ?? to))
    }
    if (range.empty) {
      const word = state.wordAt(from)
      const left = word?.from ?? from, right = word?.to ?? to
      const open = mark + colorPrefix(command)
      let boundary = left
      let delta = word ? (from === right ? open.length + mark.length : open.length) : open.length
      for (const n of spans(state, left, right, mark)) {
        // Only replace the delimiters that actually touch the word.
        // Markup outside the word remains editable, even when unfinished.
        const erase = (a: number, b: number) => {
          if (a === b || a > right || b < left) return
          const end = a + n.width
          add(a, end)
          boundary = Math.min(boundary, a)
          if (end <= from) delta -= end - a
        }
        erase(n.from, n.start)
        if (!n.open) erase(n.end, n.to)
      }
      if (!word) add(left, left, open + mark)
      else {
        add(left, left, open)
        add(right, right, mark)
      }
      const original = range.head
      return (changes: ChangeSet) => {
        const before = changes.mapPos(boundary, -1) - boundary
        return EditorSelection.cursor(Math.max(0, Math.min(changes.newLength, original + before + delta)))
      }
    }
    if (from === to) {
      // Selecting the leading space after HTML targets the styled
      // continuation, which has no opening delimiter of its own.
      const tail = matches.find(n => n.from >= range.from && n.start === n.from && n.end > to)
      if (tail) {
        add(tail.from, tail.from, mark)
        add(tail.end, tail.to, mark)
        return (changes: ChangeSet) => EditorSelection.cursor(changes.mapPos(from, 1))
      }
      return cursor(from)
    }
    const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number
    for (let i = first; i <= last; i++) {
      const line = state.doc.line(i)
      const part = lineContent(state, line, range)
      if (!part) continue
      let left = part.from, right = part.to
      for (const n of matches) {
        if (n.from > right || n.to < left || n.from < line.from || n.to > line.to) continue
        if (n.from === right || n.to === left) {
          remove(n, left, right)
          continue
        }
        remove(n)
        left = Math.min(left, n.from === n.start && left >= n.end ? n.end : n.from)
        right = Math.max(right, n.to)
      }
      add(left, left, mark + colorPrefix(command))
      add(right, right, mark)
    }
    return mapped(from, to)
  }
  const targets = state.selection.ranges.map(plan)
  const changes = state.changes([...edits.values()].sort((a, b) => a.from - b.from || a.to - b.to))
  const selection = EditorSelection.create(targets.map(target => target(changes)))
  view.dispatch({ changes, selection, userEvent: "input.type.format", scrollIntoView: true })
  return true
}

/** Insert an empty destination or keep the caret in the wiki brackets. */
export function insertLink(view: EditorView, wiki = false) {
  const { state } = view
  if (state.readOnly || view.composing) return false
  view.dispatch(state.changeByRange(({ from, to }) => {
    const text = state.doc.sliceString(from, to)
    const insert = wiki ? "[[" + text + "]]" : "[" + text + "]()"
    return { changes: { from, to, insert }, range: EditorSelection.cursor(to + (wiki ? 2 : text ? 3 : 1)) }
  }), { userEvent: "input.link", scrollIntoView: true })
  return true
}
