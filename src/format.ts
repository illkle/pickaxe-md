import { syntaxTree } from "@codemirror/language"
import { EditorSelection, type ChangeSet, type EditorState, type SelectionRange } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { clearFormatting, contentStart, lineContent, toggleComments, toggleHighlights } from "./format-ranges.js"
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
    const strip = mark && (!match || match === mark)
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
    const open = node.name.startsWith("Open")
    const delim = open ? ({ OpenItalic: "*", OpenStrong: "**", OpenBoth: mark === "*" ? "*" : "**", OpenStrike: "~~",
      OpenHighlight: "==", OpenCode: "`" } as Record<string, string>)[node.name] : marks[node.name]
    if (!delim || (mark && delim !== mark)) return
    const width = delim === "`" ? node.node.firstChild!.to - node.from : delim.length
    let a = node.from, b = node.to, size = width
    if (delim === "*" || delim === "**") {
      // A triple run has one visible boundary for both emphasis commands.
      const parent = node.node.parent, inner = node.node.getChild("StrongEmphasis")
      if (parent?.name === "Emphasis" && a === parent.from + 1 && b === parent.to - 1) {
        a--; b++; size = 3
      } else if (node.name === "Emphasis" && inner?.from === a + 1 && inner.to === b - 1 || node.name === "OpenBoth") {
        size = 3
      }
    }
    const start = a + size
    const color = delim === "==" ? highlightColor(state.doc.sliceString(start, start + 2)) : null
    if (a > to || b < from) return
    found.push({ from: a, start: start + (color?.symbol ? 2 : 0), end: open ? b : b - size, to: b, width, open })
  } })
  return found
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
  function add(from: number, to: number, insert = "") {
    edits.set(from + "/" + to + "/" + insert, { from, to, insert })
  }
  function remove(span: Span) {
    add(span.from, mark && span.start - span.from === 3 ? span.from + span.width : span.start)
    if (!span.open) add(span.end, mark && span.to - span.end === 3 ? span.end + span.width : span.to)
  }
  // A single command has one direction. For mixed selections the first
  // range determines whether to apply or remove this style.
  let removeOnly: boolean | undefined
  const plan = (range: SelectionRange) => {
    const { from, to } = trim(state, range.from, range.to)
    const cursor = (pos: number) => (changes: ChangeSet) => EditorSelection.cursor(changes.mapPos(pos, -1))
    const mapped = (a: number, b: number) => (changes: ChangeSet) => {
      const start = changes.mapPos(a, 1), end = changes.mapPos(b, -1)
      return range.head < range.anchor ? EditorSelection.range(end, start) : EditorSelection.range(start, end)
    }
    if (command === "code" && state.doc.lineAt(from).to >= to) {
      const line = state.doc.lineAt(from)
      const node = syntaxTree(state).resolve(line.from + /^\s*/.exec(line.text)![0].length, 1)
      if (node.name === "CodeBlock" || node.parent?.name === "CodeBlock") return range.empty ? cursor(from) : mapped(from, to)
    }
    const matches = spans(state, from, to, mark)
    const content = contentStart(state, from, to)
    const enclosing = matches.find(n => n.from <= content && n.to >= to)
    if (range.empty && enclosing && from === enclosing.end && !enclosing.open)
      return cursor(enclosing.end + enclosing.width)
    const insideMark = range.empty && from > 0 && /[*_]/.test(state.doc.sliceString(from - 1, from)) &&
      state.doc.sliceString(from - 1, from) !== state.doc.sliceString(from, from + 1)
    const formatted = !!enclosing && !insideMark && (range.empty
      ? from > enclosing.start && (from < enclosing.end || enclosing.open) && !state.doc.sliceString(from, from + mark.length).startsWith(mark)
      : from < enclosing.end && to > enclosing.start)
    removeOnly ??= formatted
    if (removeOnly || formatted) {
      if (removeOnly && formatted) remove(enclosing)
      return range.empty ? cursor(from) : mapped(from, to)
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
          if (a > right || b < left) return
          const end = b - a === 3 ? a + n.width : b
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
    if (from === to) return cursor(from)
    const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number
    for (let i = first; i <= last; i++) {
      const line = state.doc.line(i)
      const part = lineContent(state, line, range)
      if (!part) continue
      let left = part.from, right = part.to
      for (const n of matches) {
        if (n.from >= right || n.to <= left || n.from < line.from || n.to > line.to) continue
        remove(n)
        left = Math.min(left, n.from)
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
