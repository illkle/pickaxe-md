import { syntaxTree } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
import { EditorSelection, type EditorState, type Line, type SelectionRange } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { highlightColor } from "./colors.js"

// Ignore heading, quote and list markers when testing whether the
// selection is already formatted. A task checkbox is part of the range.
export function contentStart(state: EditorState, from: number, to: number) {
  const end = Math.min(state.doc.lineAt(from).to, to)
  const prefix = /^[ \t]*(?:(?:>[ \t]?)+(?:\[![^\]]+\][-+]?)?[ \t]*|#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+)?/.exec(
    state.doc.sliceString(from, end))![0]
  return from + prefix.length
}

export function lineContent(state: EditorState, line: Line, range: SelectionRange) {
  const prefix = /^(?:\s*>[ \t]?)*[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?|#{1,6}[ \t]+)?/.exec(line.text)![0]
  const callout = prefix.includes(">") ? /^\[![^\]\n]+\][-+]?[ \t]*/.exec(line.text.slice(prefix.length))?.[0] : ""
  const start = Math.max(line.from + prefix.length + (callout?.length ?? 0), range.from)
  const end = Math.min(line.to, range.to)
  if (start >= end || /^#{1,6}\s.*\s#+\s*$/.test(line.text)) return
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(start, 1); node; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "HeaderMark" && node.parent?.name.startsWith("Setext")) return
  }
  const text = line.text.slice(start - line.from, end - line.from)
  const from = start + text.length - text.trimStart().length, to = start + text.trimEnd().length
  if (from < to) return { from, to }
}

// Clear only syntactic tokens touched by the selection. A selection in the
// middle of a styled word does not reach either delimiter.
export function clearFormatting(view: EditorView) {
  const { state } = view
  const tokens: { from: number, to: number }[] = []
  for (const range of state.selection.ranges) {
    if (range.empty) continue
    const remove = (from: number, to: number) => {
      if (from <= range.to && to >= range.from && from < to) tokens.push({ from, to })
    }
    const slice = (a: number, b: number) => state.doc.sliceString(a, b)
    syntaxTree(state).iterate({ from: Math.max(0, range.from - 4), to: range.to + 4, enter({ name, from, to, node }) {
      if (name === "InlineComment" || name === "BlockComment") {
        remove(from, from + 2)
        if (to >= from + 4 && slice(to - 2, to) === "%%") remove(to - 2, to)
      } else if (name === "FencedCode") {
        const first = state.doc.lineAt(from)
        remove(from, first.to)
        const end = state.doc.lineAt(to)
        if (end.number !== first.number && /^\s*(?:`{3,}|~{3,})\s*$/.test(end.text)) remove(end.from, to)
        return false
      } else if (name === "NoteRef" || name === "NoteLabel") {
        const end = from + slice(from, to).trimEnd().length
        remove(from, from + 2)
        remove(end - (name === "NoteRef" ? 1 : 2), end)
      } else if (name === "LinkLabel") {
        remove(from, from + 1)
        remove(to - 1, to)
      } else if (name === "Hashtag") {
        remove(from, from + 1)
      } else if (name === "QuoteMark" || name === "HeaderMark" || name === "ListMark") {
        const line = state.doc.lineAt(from)
        const rest = line.text.slice(to - line.from)
        if (name === "ListMark" && !rest) return
        const space = /^[ \t]/.test(rest) ? 1 : 0
        remove(from, to + space)
        const title = name === "QuoteMark" && /^\[![^\]]+\][-+]?[ \t]*/.exec(rest.slice(space))
        if (title) remove(to + space, to + space + title[0].length)
      } else if (name === "HighlightMark" || name === "OpenMark") {
        const color = node.parent?.from === from && slice(from, to) === "==" ? highlightColor(slice(to, to + 2)) : null
        remove(from, to + (color?.symbol?.length ?? 0))
      } else if (name === "EmphasisMark" && node.parent?.name === "Emphasis" &&
          node.parent.getChild("StrongEmphasis")?.from === node.parent.from + 1 &&
          node.parent.getChild("StrongEmphasis")?.to === node.parent.to - 1) {
        if (from === node.parent.from) remove(from, from + 3)
        else remove(to - 3, to)
      } else if (["LinkMark", "EmphasisMark", "StrikethroughMark", "CodeMark", "TaskMarker"].includes(name)) {
        remove(from, to)
      }
    } })
  }
  if (!tokens.length) return true
  const changes: typeof tokens = []
  for (const token of tokens.sort((a, b) => a.from - b.from)) {
    const last = changes.at(-1)
    if (last && last.to >= token.from) last.to = Math.max(last.to, token.to)
    else changes.push(token)
  }
  view.dispatch({ changes, userEvent: "input.type.format", scrollIntoView: true })
  return true
}

interface Pair { from: number, start: number, end: number, to: number }
function pairs(state: EditorState, range: SelectionRange, comment: boolean) {
  const result: Pair[] = []
  syntaxTree(state).iterate({ from: Math.max(0, range.from - 1), to: range.to + 1, enter({ name, from, to }) {
    if (comment ? name !== "BlockComment" && name !== "InlineComment" : name !== "Highlight") return
    if (from > range.to || to < range.from) return
    if (!comment && state.doc.lineAt(from).to < to) return
    const color = comment ? null : highlightColor(state.doc.sliceString(from + 2, from + 4))
    const closed = !comment || to - from >= 4 && state.doc.sliceString(to - 2, to) === "%%"
    const start = from + 2 + (color?.symbol.length ?? 0), end = closed ? to - 2 : to
    if (start < end || comment && start === end) result.push({ from, start, end, to })
  } })
  return result
}

export function toggleComments(view: EditorView) {
  const { state } = view
  const changes = new Map<string, { from: number, to: number, insert: string }>()
  const edit = (from: number, to: number, insert = "") =>
    changes.set([from, to, insert].join("/"), { from, to, insert })
  const regions = state.selection.ranges.map(range => {
    const found = pairs(state, range, true)
    const content = contentStart(state, range.from, range.to)
    const enclosing = found.find(p => range.empty ? p.start < range.from && range.from <= p.end :
      p.from <= content && p.to >= range.to && p.start < p.end)
    return { found, range, enclosing }
  })
  const remove = regions.every(r => r.enclosing)
  const ranges = regions.map(({ found, range, enclosing }) => {
    if (enclosing) {
      if (!remove) return range
      edit(enclosing.from, enclosing.start)
      if (enclosing.end < enclosing.to) edit(enclosing.end, enclosing.to)
      return range
    }
    const word = range.empty ? state.wordAt(range.head) : null
    const from = word?.from ?? range.from, to = word?.to ?? range.to
    let start = from, end = to, left = from, right = to
    if (from === to) {
      const bound = found.find(p => p.from <= from && from <= p.to)
      if (bound) {
        if (bound.start === bound.end && from === bound.start) return range
        const pos = from <= bound.start ? bound.from : bound.to
        edit(pos, pos, "%%")
        return { cursor: pos, offset: pos === bound.from ? 2 : 0 }
      }
      edit(from, from, "%%%%")
      return { cursor: from, offset: 2 }
    }
    for (const part of found) {
      if (part.from > to || part.to < from) continue
      if (part.start === part.end && part.from <= from && part.to >= to)
        return { cursor: from, offset: 2 }
      if (part.from <= from) {
        start = -1
        if (from < part.start) left = part.from
      } else edit(part.from, part.start)
      if (part.to >= to && part.to > part.end) {
        end = -1
        if (to > part.end) right = part.end
      } else if (part.to > part.end && part.to > from) edit(part.end, part.to)
    }
    if (start >= 0) edit(start, start, "%%")
    if (end >= 0) edit(end, end, "%%")
    return range.head < range.anchor ? EditorSelection.range(right, left) : EditorSelection.range(left, right)
  })
  const set = state.changes([...changes.values()].sort((a, b) => a.from - b.from || a.to - b.to))
  const selection = EditorSelection.create(ranges.map(r => "cursor" in r
    ? EditorSelection.cursor(set.mapPos(r.cursor, -1) + r.offset)
    : r.map(set)), state.selection.mainIndex)
  view.dispatch({ changes: set, selection, userEvent: "input.type.format", scrollIntoView: true })
  return true
}

// Changing the color affects the current highlight. A wider selection
// merges matching highlights and splits spans of a different color at
// the selection boundaries. Keep the original symbol when possible.
export function toggleHighlights(view: EditorView, color?: string) {
  const { state } = view
  const changes = new Map<string, { from: number, to: number, insert: string }>()
  const edit = (from: number, to: number, insert = "") =>
    changes.set([from, to, insert].join("/"), { from, to, insert })
  const symbol = (p: Pair) => state.doc.sliceString(p.from + 2, p.start)
  const same = (value: string) => color == null || value === color || !!color &&
    highlightColor(value).symbol === color

  const targets = state.selection.ranges.map(range => {
    const found = pairs(state, range, false)
    let word = range.empty ? state.wordAt(range.head) : null
    if (range.empty && !found.length) {
      // A still-open highlight is one active run through the end of the line.
      const line = state.doc.lineAt(range.head)
      const side = range.head === line.to ? -1 : 1
      for (let node: SyntaxNode | null = syntaxTree(state).resolve(range.head, side); node; node = node.parent) {
        if (node.name !== "OpenHighlight" && node.name !== "Highlight") continue
        if (node.from < line.from) {
          if (range.head > node.to - 2) {
            const open = "==" + (color ?? "")
            edit(node.to - 2, node.to - 2, open + "==")
            return { cursor: node.to - 2, offset: open.length + range.head - (node.to - 2) }
          }
          break
        }
        word = EditorSelection.range(Math.max(node.from, line.from), Math.min(node.to, line.to))
        break
      }
    }
    if (range.empty && !word && !found.length) {
      const open = "==" + (color ?? "")
      edit(range.head, range.head, open + "==")
      return { cursor: range.head, offset: open.length }
    }
    const selected = word ?? range
    const first = state.doc.lineAt(selected.from), last = state.doc.lineAt(selected.to)
    let target = range
    for (let i = first.number; i <= last.number; i++) {
      const line = state.doc.line(i)
      const part = !range.empty ? lineContent(state, line, selected) : selected
      if (!part) continue
      const matches = found.filter(p => range.empty || p.to > part.from && p.from < part.to)
      const current = matches.find(p => range.empty || p.from <= part.from && p.to >= part.to)
      if (current && same(symbol(current))) {
        edit(current.from, current.start)
        edit(current.end, current.to)
        continue
      }
      if (current && (range.empty || part.from <= current.start && part.to >= current.end)) {
        const { from, start, end, to } = current
        edit(from, start, "==" + color)
        if (range.empty) target = EditorSelection.cursor(range.head <= start ? from : Math.min(range.head, end))
        else {
          const left = range.from < start ? Math.min(range.from, from) : range.from
          const right = range.to > end && range.to <= to ? end : range.to
          target = range.head < range.anchor ? EditorSelection.range(right, left) : EditorSelection.range(left, right)
        }
        continue
      }
      let left = part.from, right = part.to
      const colors = new Set(matches.map(symbol))
      const existing = colors.size === 1 ? symbol(matches[0]) : ""
      const chosen = same(existing) ? existing : color ?? ""
      let open = "==" + chosen, close = "=="
      for (const p of matches) {
        const old = symbol(p)
        if (left > p.start && left <= p.end && !same(old)) open = "==" + open
        else {
          if (left >= p.from) left = p.start
          edit(p.from, p.start)
        }
        if (right < p.end && right >= p.start && !same(old)) close += "==" + old
        else {
          if (right <= p.to) {
            right = p.end
            if (range.to >= p.end && range.to <= p.to && !range.empty) target = range.head < range.anchor ?
              EditorSelection.range(right, range.from) : EditorSelection.range(range.from, right)
          }
          edit(p.end, p.to)
        }
      }
      edit(left, left, open)
      edit(right, right, close)
    }
    return target
  })
  const set = state.changes([...changes.values()].sort((a, b) => a.from - b.from || a.to - b.to))
  const selection = EditorSelection.create(targets.map(r => "cursor" in r
    ? EditorSelection.cursor(set.mapPos(r.cursor, -1) + r.offset)
    : r.map(set)), state.selection.mainIndex)
  view.dispatch({ changes: set, selection, userEvent: "input.type.format", scrollIntoView: true })
  return true
}
