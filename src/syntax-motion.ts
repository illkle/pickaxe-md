import { syntaxTree } from "@codemirror/language"
import { countColumn, EditorSelection, type EditorState, type Text } from "@codemirror/state"
import { Direction, type Command, type KeyBinding } from "@codemirror/view"
import type { Tree } from "@lezer/common"
import { highlightColor } from "./colors.js"
import { codePrefix } from "./inline-tokens.js"
import { definitionTarget } from "./link-reference.js"
import { literalInline } from "./inline-literals.js"
import { htmlTag } from "./html-tags.js"
import { headingStart, listStart, quoteStart } from "./line-context.js"
import { calloutLabel, quoteDepth, quoteLine } from "./quote-context.js"
import { codeTokenEdges, type CodeTokenizer } from "./markers.js"

// The syntax shortcut walks formatted runs, including punctuation, and
// skips plain prose. Lezer also emits structural nodes for every paragraph.
// Project the styled spans onto ordered token edges once per syntax tree.
type Token = { from: number, to: number, skip: boolean, through?: number }
type ListStart = { number: number, width: number, to: number }
const tokens = new WeakMap<Tree, { parts: Token[], containers: Set<number>, code: readonly CodeTokenizer[] }>()
const span = /^(?:Emphasis|FormattingRun|StrongEmphasis|Highlight|Strikethrough|InlineCode|Open\w+|Link|Autolink|Image|BlockId)$/

// HTML owns its text, including inside a styled list, quote or heading.
// Only tag syntax and entities are stops. Adjacent nested tag brackets
// (for example the "><" of "<b><i>") form one token.
function htmlStops(raw: string, start: number, parts: Token[]) {
  let end = -1
  for (const tag of raw.matchAll(/<\/?[a-z][\w-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|&(?:#\d+|#x[\da-f]+|[a-z][a-z0-9]+);/gi)) {
    const from = start + tag.index
    for (const token of tag[0].matchAll(/<\/?|\/?>|[^\s="'<>/]+|"[^"]*"|'[^']*'/g)) {
      const pos = from + token.index, to = pos + token[0].length
      if (pos === end && token[0][0] === "<") parts[parts.length - 1].to = to
      else parts.push({ from: pos, to, skip: false })
      end = token[0].endsWith(">") ? to : -1
    }
  }
}

// Lezer keeps lazy continuations in a ListItem. Only aligned rows have
// a list-line boundary. A tab can align the text in columns without
// providing enough source characters to give the indentation a token.
function listLines(doc: Text, starts: ListStart[], rows: Set<number>, add: (from: number, to: number) => void) {
  const stack: ListStart[] = []
  for (let i = 0, number = 1; i < starts.length || stack.length; number++) {
    if (!stack.length) number = starts[i].number
    if (number > doc.lines) break
    const row = doc.line(number), start = starts[i]
    const indent = /^[ \t]*/.exec(row.text)![0], columns = countColumn(indent, 4)
    if (indent.length < row.length)
      while (stack.length && (stack.at(-1)!.to < row.from || columns < stack.at(-1)!.width)) stack.pop()
    if (start?.number === number) {
      stack.push(start)
      rows.add(row.from)
      i++
      continue
    }
    if (!stack.length) continue
    const from = row.from + indent.length
    if (indent.length >= stack.at(-1)!.width) {
      add(row.from, from)
      if (!/^(?:[-+*]|\d+[.)])[ \t]/.test(row.text.slice(indent.length))) rows.add(row.from)
    }
    add(from, row.to)
  }
}

function stops(state: EditorState) {
  const tree = syntaxTree(state)
  const code = state.facet(codeTokenEdges)
  const cached = tokens.get(tree)
  if (cached?.code === code) return cached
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
  let prefixEnd = -1, emphasisEnd = -1, throughQuote = 0
  const merged = new Set<number>()
  const lists: ListStart[] = []
  const html: { from: number, to: number, depth: number }[] = []
  const containers = new Set<number>()
  // Inside a lazy quote, text after a definition marker resumes
  // quote styling after its separator. Plain definitions have no run.
  function definitionBody(end: number) {
    const row = state.doc.lineAt(end)
    if (!containers.has(row.from) || !quoteDepth(state.doc, tree, row)) return
    const next = end + /^[ \t]*/.exec(row.text.slice(end - row.from))![0].length
    if (next > end) { edge(end, -1); edge(next, 1) }
  }
  tree.iterate({ enter(n) {
    const { name, from, to } = n
    if (from < prefixEnd && to <= prefixEnd) return false
    if (literalInline(n.node)) return false
    if (name === "OpenInlineNote") {
      add(from, to)
      edge(from + 2)
    } else if (name === "HorizontalRule") {
      const line = state.doc.lineAt(from)
      containers.add(line.from)
      if (/^[-*][ \t]/.test(text(from, from + 2))) add(line.from, from)
      add(from, to)
    } else if (span.test(name)) {
      // Formatting that continues on the next line starts a new token
      // after the indentation, even when Lezer gives us one inline node.
      if (state.doc.lineAt(from).to < to) lines(from, to, true)
      else add(from, to)
    } else if (name === "Blockquote") {
      let last = state.doc.lineAt(to).number
      if (last <= throughQuote) return
      while (last < state.doc.lines && quoteLine(state.doc, tree, state.doc.line(last)).next) last++
      for (let i = Math.max(throughQuote + 1, state.doc.lineAt(from).number); i <= last; i++) {
        const row = state.doc.line(i)
        if (!quoteDepth(state.doc, tree, row)) continue
        containers.add(row.from)
        const explicit = row.text.match(/^[ \t]*(?=>)/)?.[0]
        const firstPrefix = explicit && (i === 1 || !quoteLine(state.doc, tree, state.doc.line(i - 1)).next)
        add(row.from + (firstPrefix ? explicit.length : 0), row.to)
        edge(row.from + /^[ \t]*/.exec(row.text)![0].length)
      }
      throughQuote = Math.max(throughQuote, last)
    } else if (/^(ATX|Setext)Heading\d$/.test(name)) {
      if (!name.startsWith("ATX") || headingStart(state.doc, n.node) &&
          !/^#+\t/.test(text(from, Math.min(to, from + 7)))) lines(from, to, true)
    } else if (name === "FencedCode") {
      // A quoted fence keeps each intervening quote prefix as a stop.
      if (quoteDepth(state.doc, tree, state.doc.lineAt(from))) return
      lines(from, to)
      for (const tokenize of code) tokenize(state, n.node, edge)
      for (let i = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number; i <= last; i++)
        containers.add(state.doc.line(i).from)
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
      if (name === "ListMark") {
        if (!listStart(state.doc, n.node)) return
        lists.push({ number: row.number, width: to - row.from + 1, to: n.node.parent!.to })
      }
      if (name === "QuoteMark" && !quoteStart(state.doc, n.node)) return
      const tail = row.text.slice(to - row.from)
      if (name === "HeaderMark" && (tail.startsWith("\t") ||
          n.node.parent!.from >= row.from && !headingStart(state.doc, n.node.parent!))) return
      add(name === "ListMark" ? row.from : from, row.to)
      const spaces = / {2,}$/.exec(row.text)
      if (spaces) for (let i = row.from + spaces.index; i < row.to; i++) edge(i)
      const suffix = name === "HeaderMark" ? /^[ \t]?/.exec(tail) : /^[ \t]*/.exec(tail)
      prefixEnd = to + (suffix?.[0].length ?? 0)
      if (name === "QuoteMark") prefixEnd += calloutLabel(state.doc, tree, row, prefixEnd)?.length ?? 0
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
      const definition = n.node.parent?.name === "LinkReference"
      add(from, to + Number(definition))
      if (definition) definitionBody(to + 1)
      if (from + 2 < to) { edge(from + 1); edge(to - 1) }
    } else if (name === "TaskMarker") {
      add(from, to)
      const row = state.doc.lineAt(from)
      const mark = n.node.parent?.parent?.getChild("ListMark")
      if (!mark || mark.from < row.from || !listStart(state.doc, mark)) { edge(from + 1); edge(to - 1) }
    } else if (name === "TableDelimiter") {
      for (const match of text(from, to).matchAll(/\|/g)) add(from + match.index, from + match.index + 1)
    } else if (name.endsWith("Mark")) {
      if (name === "CodeMark" && n.node.parent?.name === "FencedCode") return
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
      if (name === "NoteLabel") definitionBody(end)
    } else if (name === "NoteDefinition" || name === "LinkReference" && state.doc.lineAt(from).from === from) {
      // Only the label and indentation have a style. Plain prose at the
      // end of the definition is reached from within the same line.
      for (let i = state.doc.lineAt(from).number + 1, last = state.doc.lineAt(to).number; i <= last; i++) {
        const row = state.doc.line(i)
        containers.add(row.from)
        add(row.from, row.from + (row.text.match(/^\s+/)?.[0].length ?? 0))
      }
    } else if (name === "Comment" || name === "CommentBlock") {
      const raw = text(from, to), end = raw.indexOf("-->")
      lines(from, end < 0 || raw.startsWith("<!--", end + 3) ? to : from + end + 3, true)
      return false
    } else if (name === "InlineComment" || name === "BlockComment") {
      lines(from, to)
      edge(from + 2)
      if (text(to - 2, to) === "%%") edge(to - 2)
    } else if (name === "HTMLBlock" || name === "HTMLTag") {
      const depth = name === "HTMLTag" ? htmlTag(text(from, to))?.depth ?? 0 : 0
      const parent = html.at(-1)
      if (parent && parent.depth > 0 && parent.to > from) {
        parent.depth += depth
        if (!parent.depth) parent.to = to
      } else html.push({ from, to: depth > 0 ? n.node.parent?.to ?? to : to, depth })
      return false
    }
  } })
  listLines(state.doc, lists, containers, add)
  for (const region of html) { edge(region.from); edge(region.to) }
  let depth = 0, last = 0, nextHTML = 0
  const parts: Token[] = []
  for (const pos of Array.from(delta.keys()).sort((a,b) => a - b)) {
    if (!merged.has(pos)) {
      const region = html[nextHTML]
      if (region && last >= region.from) {
        if (pos === region.to) {
          htmlStops(text(region.from, pos), region.from, parts)
          nextHTML++
        }
      } else if (depth) {
        const skip = pos - last <= 2 && /^[\s,.:;]*$/.test(text(last, pos)) &&
          !(containers.has(last) && pos === state.doc.lineAt(last).to)
        parts.push({ from: last, to: pos, skip })
      }
      last = pos
    }
    depth += delta.get(pos)!
  }
  // A short indentation token normally joins the next style. With
  // only prose after it, stop at the far edge of this line instead.
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part.skip || !containers.has(part.from)) continue
    const end = state.doc.lineAt(part.from).to
    if ((parts[i + 1]?.from ?? Infinity) > end) {
      part.skip = false
      part.through = end
    }
  }
  const result = { parts, containers, code }
  tokens.set(tree, result)
  return result
}

function jump(right: boolean, extend: boolean): Command {
  return view => {
    if (view.composing) return false
    const { state } = view, { parts, containers } = stops(state)
    const ranges = state.selection.ranges.map(r => {
      const forward = right === (view.textDirectionAt(r.head) === Direction.LTR)
      let low = 0, high = parts.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (forward ? parts[mid].to <= r.head : parts[mid].from < r.head) low = mid + 1
        else high = mid
      }
      // Short separators are skipped from outside. A caret already
      // inside one still moves to the edge of that token.
      if (forward) while (parts[low]?.skip && parts[low].from >= r.head) low++
      else while (parts[low - 1]?.skip && parts[low - 1].to <= r.head) low--
      let head = forward ? parts[low]?.to ?? state.doc.length : parts[low - 1]?.from ?? 0
      if (forward && parts[low]?.through && parts[low].from >= r.head) head = parts[low].through!
      const line = state.doc.lineAt(r.head)
      // Within a sparse block, reach its edge before jumping out.
      if (forward && r.head < line.to && head > line.to || !forward && r.head > line.from && head < line.from) {
        for (let n = syntaxTree(state).resolve(line.to, -1); n.parent; n = n.parent) {
          if (n.name === "NoteDefinition" || containers.has(line.from) || n.name === "LinkReference" && n.from === line.from ||
            forward && /^#{1,6}(?: |$)/.test(line.text) && /^ATXHeading/.test(syntaxTree(state).resolve(line.from, 1).parent?.name ?? "")) {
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
