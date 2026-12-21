import { continuedFormatting, continuesStyle } from "./continued-formatting.js"
import { syntaxTree } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
import { ChangeSet, EditorSelection, type EditorState, type Line, type SelectionRange } from "@codemirror/state"
import { highlightColor } from "./colors.js"
import { isLiteral } from "./index.js"
import { literalInline } from "./inline-literals.js"
import { formattingSpans } from "./inline-runs.js"
import { selectionStyles } from "./format-state.js"

export function lineContent(state: EditorState, line: Line, range: SelectionRange) {
  const prefix = /^(?:\s*>[ \t]?)*[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?|#{1,6}[ \t]+)?/.exec(line.text)![0]
  const callout = prefix.includes(">") ? /^\[![^\]\n]+\][-+]?[ \t]*/.exec(line.text.slice(prefix.length))?.[0] : ""
  const start = Math.max(line.from + prefix.length + (callout?.length ?? 0), range.from)
  const end = Math.min(line.to, range.to)
  if (start >= end || /^#{1,6}\s.*\s#+\s*$/.test(line.text)) return
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(start, 1); node; node = node.parent) {
    if (node.name === "FencedCode" && (range.from < line.from || range.to > line.to) ||
        node.name === "HeaderMark" && node.parent?.name.startsWith("Setext")) return
  }
  const text = line.text.slice(start - line.from, end - line.from)
  const from = start + text.length - text.trimStart().length, to = start + text.trimEnd().length
  if (from < to) return { from, to }
}

// Clear only syntactic tokens touched by the selection. A selection in the
// middle of a styled word does not reach either delimiter.
export function clearFormatting(state: EditorState, input: readonly SelectionRange[]) {
  const tokens: { from: number, to: number }[] = []
  for (const range of input) {
    if (range.empty) continue
    const remove = (from: number, to: number) => {
      if (from <= range.to && to >= range.from && from < to) tokens.push({ from, to })
    }
    const slice = (a: number, b: number) => state.doc.sliceString(a, b)
    syntaxTree(state).iterate({ from: state.doc.lineAt(range.from).from, to: range.to + 4, enter({ name, from, to, node }) {
      if (isLiteral(state, from, to)) return false
      for (const p of continuedFormatting(state, node)) if (!p.open) remove(p.end, p.to)
      // An escaped wiki alias can look like nested shortcut links to
      // the Markdown parser. Keep it intact even without a wiki module.
      if ((name === "Image" || name === "Link") && /^!?\[\[[^\]\n]+\]\]$/.test(slice(from, to))) return false
      if ((name === "OpenCode" || name === "InlineCode") && literalInline(node, state)) return false
      if (continuesStyle(state, node)) return false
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
        if (!literalInline(node, state)) remove(from, from + 1)
      } else if (name === "QuoteMark" || name === "HeaderMark" || name === "ListMark") {
        const line = state.doc.lineAt(from)
        const rest = line.text.slice(to - line.from)
        if (name === "ListMark" && !rest) return
        const space = /^[ \t]/.test(rest) ? 1 : 0
        const title = name === "QuoteMark" && /^\[![^\]]+\][-+]?[ \t]*/.exec(rest.slice(space))
        remove(from, to + space + (title ? title[0].length : 0))
      } else if (name === "HighlightMark" || name === "OpenMark" || name === "ColorMark") {
        const color = (name === "ColorMark" || node.parent?.from === from) && slice(from, to).startsWith("==") ? highlightColor(slice(to, to + 2)) : null
        remove(from, to + (color?.symbol?.length ?? 0))
      } else if (name === "EmphasisMark" && node.parent) {
        if (literalInline(node.parent, state)) return
        // A shared triple boundary is one token, even if the bold
        // and italic spans end (or begin) at different positions.
        const adjacent = from === node.parent.from ? node.nextSibling?.firstChild : node.prevSibling?.lastChild
        if (adjacent?.name === "EmphasisMark" && (adjacent.from === to || adjacent.to === from) &&
            adjacent.parent && !literalInline(adjacent.parent, state))
          remove(Math.min(from, adjacent.from), Math.max(to, adjacent.to))
        else remove(from, to)
      } else if (["LinkMark", "StrikethroughMark", "CodeMark", "TaskMarker", "ItalicMark", "BoldMark", "BothMark", "StrikeMark"].includes(name)) {
        remove(from, to)
      }
    } })
  }
  if (!tokens.length) return
  const changes: typeof tokens = []
  for (const token of tokens.sort((a, b) => a.from - b.from)) {
    const last = changes.at(-1)
    if (last && last.to >= token.from) last.to = Math.max(last.to, token.to)
    else changes.push(token)
  }
  return { changes: state.changes(changes) }
}

interface Pair { from: number, start: number, end: number, to: number }
function pairs(state: EditorState, range: SelectionRange, comment: boolean) {
  const result: Pair[] = []
  function add(from: number, start: number, end: number, to: number) {
    if (from > range.to || to < range.from || !comment && state.doc.lineAt(from).to < to) return
    // A command removes one pair even when the preview conceals a
    // longer run. Extra equals signs are part of the selected text.
    if (!comment) start += highlightColor(state.sliceDoc(start, start + 2)).symbol.length
    if (start < end || comment && start === end) result.push({ from, start, end, to })
  }
  syntaxTree(state).iterate({ from: Math.max(0, range.from - 1), to: range.to + 1, enter({ name, from, to, node }) {
    // HTML comments have no Markdown delimiters to remove. A mixed
    // selection extends over the whole comment before adding %%.
    if (comment && (name === "Comment" || name === "CommentBlock")) add(from, from, to, to)
    else if (isLiteral(state, from, to)) return false
    else if (comment && (name === "BlockComment" || name === "InlineComment")) {
      const closed = to - from >= 4 && state.sliceDoc(to - 2, to) === "%%"
      add(from, from + 2, closed ? to - 2 : to, to)
    } else if (!comment && name === "Highlight") add(from, from + 2, to - 2, to)
    else if (!comment && name === "FormattingRun") for (const p of formattingSpans(node))
      if (p.kind === "highlight" && !p.open) add(p.from, p.from + 2, p.to - 2, p.to)
  } })
  return result
}

export function toggleComments(state: EditorState, ranges?: readonly SelectionRange[]) {
  const input = ranges ?? state.selection.ranges
  const edits = new Map<string, { from: number, to: number, insert: string }>()
  const edit = (from: number, to: number, insert = "") =>
    edits.set([from, to, insert].join("/"), { from, to, insert })
  const commented = input.map(r => selectionStyles(state, r).has("comment"))
  const remove = commented.every(Boolean)
  const targets = input.map((range, index) => {
    if (!remove && commented[index]) return { range, added: false }
    // A caret wraps just its word. A drag into either end of an existing
    // comment includes that whole comment, even across blank lines.
    const selected = !remove && range.empty ? state.wordAt(range.from) ?? range : range
    const found = pairs(state, selected, true)
    let { from, to } = selected
    const first = state.doc.lineAt(from).to > from ? found.find(p => p.from <= from && from < p.to) : undefined
    if (remove) {
      const current = first ?? (state.doc.lineAt(from).from < from ? found.find(p => p.from < from && p.to >= from) : undefined)
      if (current) { from = current.from; to = current.to }
    } else if (!range.empty) {
      from = first?.from ?? from
      if (state.doc.lineAt(to).from < to) to = found.find(p => p.from < to && p.to >= to)?.to ?? to
    }
    for (const p of found) {
      if (p.from < p.start && p.from <= to && p.start >= from) edit(p.from, p.start)
      if (p.end < p.to && p.end <= to && p.to >= from) edit(p.end, p.to)
    }
    if (!remove) {
      if (from === to) edit(from, from, "%%%%")
      else {
        edit(from, from, "%%")
        edit(to, to, "%%")
      }
    }
    return { range: selected, added: !remove }
  })
  const changes = state.changes([...edits.values()])
  const selection = EditorSelection.create(targets.map(({ range, added }) => {
    const mapped = range.map(changes)
    return added && mapped.empty ? EditorSelection.cursor(Math.min(changes.newLength, mapped.head + 2)) : mapped
  }), ranges ? 0 : state.selection.mainIndex)
  return { changes, selection }
}

type Interval = { from: number, to: number }
type Highlight = Interval & { color: string }

function highlightTarget(state: EditorState, range: SelectionRange, found: Pair[]): Interval[] {
  const first = state.doc.lineAt(range.from)
  if (range.empty) {
    // At either edge of a visible pair, act on the pair, even when
    // wordAt would choose the unformatted word on the other side.
    if (found.length) return [found[0]]
    const side = range.head === first.to || range.head > first.from && state.doc.sliceString(range.head - 1, range.head) === "=" ? -1 : 1
    for (let node: SyntaxNode | null = syntaxTree(state).resolve(range.head, side); node; node = node.parent) {
      if (node.name === "FormattingRun") {
        const part = formattingSpans(node).find(p => p.kind === "highlight" && p.from <= range.head && range.head <= p.to)
        if (part && part.from >= first.from) return [{ from: part.from, to: Math.min(part.to, first.to) }]
      }
      if (node.name !== "OpenHighlight" && node.name !== "Highlight") continue
      if (node.from < first.from) {
        if (range.head > node.to - 2) return [{ from: node.to - 2, to: node.to - 2 }]
        break
      }
      return [{ from: node.from, to: Math.min(node.to, first.to) }]
    }
    return [state.wordAt(range.head) ?? range]
  }
  const lines: Interval[] = []
  const last = state.doc.lineAt(range.to).number
  for (let n = first.number; n <= last; n++) {
    const part = lineContent(state, state.doc.line(n), range)
    if (part) lines.push(part)
  }
  return lines
}

// Preserve the pieces of the old color outside the new selection. Spaces
// between different colors should be unstyled, not part of either run.
function paintHighlights(state: EditorState, base: ChangeSet, old: Highlight[], paint: Highlight[]) {
  const plain = base.apply(state.doc)
  const runs = [...paint]
  let index = 0
  for (const { from, to, color } of old) {
    let start = from
    while (index < paint.length && paint[index].to <= from) index++
    for (let i = index; i < paint.length && paint[i].from < to; i++) {
      const next = paint[i]
      let end = next.from
      if (color !== next.color) while (end > start && /\s/.test(plain.sliceString(end - 1, end))) end--
      if (start < end) runs.push({ from: start, to: end, color })
      start = next.to
      if (color !== next.color) while (start < to && /\s/.test(plain.sliceString(start, start + 1))) start++
    }
    if (start < to) runs.push({ from: start, to, color })
  }
  const merged: Highlight[] = []
  for (const run of runs.sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = merged.at(-1)
    if (last && last.color === run.color && last.to >= run.from) last.to = Math.max(last.to, run.to)
    else merged.push(run)
  }
  const markers = merged.flatMap(({ from, to, color }) => [
    { from, insert: "==" + color }, { from: to, insert: "==" },
  ])
  return base.compose(ChangeSet.of(markers, plain.length))
}

export function toggleHighlights(state: EditorState, ranges?: readonly SelectionRange[], color?: string) {
  const input = ranges ?? state.selection.ranges
  const targets: Interval[] = []
  const old = new Map<number, Pair>()
  for (const range of input) {
    const found = pairs(state, range, false)
    const parts = highlightTarget(state, range, found)
    for (const { from, to } of parts) {
      const last = targets.at(-1)
      if (last && from <= last.to) last.to = Math.max(to, last.to)
      else targets.push({ from, to })
    }
    for (const p of found) if (parts.some(part => part.to > p.from && part.from < p.to)) old.set(p.from, p)
  }
  if (!targets.length) return
  const spans = [...old.values()]
  const symbol = (p: Pair) => state.doc.sliceString(p.from + 2, p.start)
  // Reuse square color markers already present in the selected text.
  const markers = new Map<string, string>()
  for (const p of spans) {
    const value = symbol(p), key = highlightColor(value).symbol
    if (!markers.has(key)) markers.set(key, value)
  }
  const base = state.changes(spans.flatMap(p => [{ from: p.from, to: p.start }, { from: p.end, to: p.to }]))
  const offsets = (from: number, to: number, value: string) => ({
    from: base.mapPos(from), to: base.mapPos(to), color: markers.get(value) ?? value,
  })
  let index = 0, remove = color == null || spans.every(p => highlightColor(symbol(p)).symbol === color)
  const paint = targets.map(({ from, to }) => {
    while (index < spans.length && spans[index].to <= from) index++
    let covered = from, common: string | undefined
    for (let i = index; i < spans.length && spans[i].from < to; i++) {
      const p = spans[i]
      if (p.from <= covered) covered = p.to
      if (p.start < to && from < p.end) {
        const value = highlightColor(symbol(p)).symbol
        common = common == null || common === value ? value : ""
      }
    }
    if (covered === from || covered < to) remove = false
    return offsets(from, to, color ?? common ?? "")
  })
  const changes = remove ? base : paintHighlights(state, base,
    spans.map(p => offsets(p.start, p.end, highlightColor(symbol(p)).symbol)), paint)
  const cursor = !ranges && !spans.length && paint.length === 1 && paint[0].from === paint[0].to
  const selection = cursor ? EditorSelection.cursor(Math.min(changes.newLength, state.selection.main.head + 2 + paint[0].color.length)) : undefined
  return { changes, selection }
}
