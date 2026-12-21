import { continuedFormatting } from "./continued-formatting.js"
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import { EditorSelection, type EditorState, type Line, type Text } from "@codemirror/state"
import { Direction, type Command, type KeyBinding } from "@codemirror/view"
import type { SyntaxNode, Tree } from "@lezer/common"
import { highlightColor } from "./colors.js"
import { codeLabels, codePrefix } from "./inline-tokens.js"
import { definitionContinuation } from "./definition.js"
import { definitionTarget } from "./link-reference.js"
import { literalInline } from "./inline-literals.js"
import { htmlTag } from "./html-tags.js"
import { commentStart, headingStart, indentColumns, listStart, quoteStart } from "./line-context.js"
import { calloutLabel, quoteDepth, quoteLine } from "./quote-context.js"
import { codeTokenEdges, type CodeTokenizer } from "./markers.js"

// The syntax shortcut walks formatted runs, including punctuation, and
// skips plain prose. Lezer also emits structural nodes for every paragraph.
// Project the styled spans onto ordered token edges only where the cursor needs them.
type Token = { from: number, to: number, skip: boolean, through?: number }
type ListStart = { number: number, width: number, to: number }
interface Stops { from: number, to: number, parts: Token[], containers: Set<number> }
const tokens = new WeakMap<Tree, { pages: Map<number, Stops>, code: readonly CodeTokenizer[] }>()
const span = /^(?:Emphasis|FormattingRun|StrongEmphasis|Highlight|Strikethrough|InlineCode|Open\w+|Link|Autolink|Image|BlockId)$/

// HTML owns its text, including inside a styled list, quote or heading.
// Only tag syntax and entities are stops. Adjacent nested tag brackets
// (for example the "><" of "<b><i>") form one token.
function htmlStops(raw: string, start: number, parts: Token[]) {
  let end = -1
  for (const tag of raw.matchAll(/<!--[\s\S]*?(?:-->|$)|<\/?[a-z][\w-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|&(?:#\d+|#x[\da-f]+|[a-z][a-z0-9]+);/gi)) {
    const from = start + tag.index
    if (tag[0].startsWith("<!--")) {
      let pos = from
      for (const line of tag[0].split("\n")) {
        const to = pos + line.length
        const first = pos + /^[ \t]*/.exec(line)![0].length
        if (to > first) parts.push({ from: first, to, skip: false })
        pos = to + 1
      }
      continue
    }
    for (const token of tag[0].matchAll(/<\/?|\/?>|[^\s="'<>/]+|"[^"]*"|'[^']*'/g)) {
      const pos = from + token.index, to = pos + token[0].length
      if (pos === end && token[0][0] === "<") parts[parts.length - 1].to = to
      else parts.push({ from: pos, to, skip: false })
      end = token[0].endsWith(">") ? to : -1
    }
  }
}

// After a blank inside an unfinished wiki label, the next paragraph
// still has delimiter stops even though the line is styled as code.
function codeLabelStops(doc: Text, row: Line, add: (from: number, to: number) => void, edge: (at: number) => void) {
  for (const label of codeLabels(row.text)) {
    add(row.from + label.from, row.from + label.start)
    if (label.pipe >= 0) add(row.from + label.pipe, row.from + label.pipe + 1)
    add(row.from + label.end, row.from + label.to)
  }
  for (const mark of row.text.matchAll(/%%|\[\^[^[\]\n]*\]|\^\[|`+|(?<![*_])(?:\*{1,2}|_{1,2})(?=[^*_\s])|(?<![=~])[=~](?=[=~])/g)) {
    const at = row.from + mark.index, value = mark[0]
    if (value.startsWith("[^")) { add(at, at + 2); add(at + value.length - 1, at + value.length) }
    else {
      add(at, at + value.length)
      if (value === "**" || value === "__") edge(at + 1)
    }
  }
  if ((row.text.match(/%%/g)?.length ?? 0) % 2 && row.number < doc.lines) {
    const next = doc.line(row.number + 1)
    add(next.from, next.to)
  }
}

// Lezer keeps lazy continuations in a ListItem. Only aligned rows have
// a list-line boundary. A tab can align the text in columns without
// providing enough source characters to give the indentation a token.
function listLines(doc: Text, starts: ListStart[], rows: Set<number>, literalRows: Set<number>, add: (from: number, to: number) => void) {
  const stack: ListStart[] = []
  for (let i = 0, number = 1; i < starts.length || stack.length; number++) {
    if (!stack.length) number = starts[i].number
    if (number > doc.lines) break
    const row = doc.line(number), start = starts[i]
    // A code or comment continuation can be flush left without
    // ending the list that resumes on the following row.
    if (literalRows.has(row.from) && start?.number !== number) continue
    const indent = /^[ \t]*/.exec(row.text)![0], columns = indentColumns(indent)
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
    // The outermost gutter owns the indentation token even when a
    // nested label establishes a larger visual tab stop.
    if (indent.length >= stack[0].width) {
      add(row.from, from)
      if (!/^(?:[-+*]|\d+[.)])[ \t]/.test(row.text.slice(indent.length))) rows.add(row.from)
    }
    add(from, row.to)
  }
}

// Only split between independent top-level blocks. In particular,
// indented code can contribute stops to the next paragraph, and a
// lazy quote or open emphasis can continue until a blank line.
const pageSize = 2048
function stops(state: EditorState, tree: Tree, at: number): Stops {
  const code = state.facet(codeTokenEdges)
  let index = tokens.get(tree)
  if (index?.code !== code) tokens.set(tree, index = { code, pages: new Map() })
  const page = Math.floor(at / pageSize)
  const cached = index.pages.get(page)
  if (cached) return cached

  const seam = (n: SyntaxNode) => /^(?:Paragraph|ATXHeading.|SetextHeading.|HorizontalRule|FencedCode|Table)$/.test(n.name) &&
    state.doc.sliceString(n.to, n.to + 2) === "\n\n"
  let from = 0, to = tree.length
  if (page) {
    for (let n = tree.topNode.childBefore(page * pageSize); n; n = n.prevSibling) {
      if (n.to < page * pageSize && seam(n)) { from = n.to + 1; break }
    }
  }
  if ((page + 1) * pageSize < tree.length) {
    for (let n = tree.topNode.childAfter((page + 1) * pageSize); n; n = n.nextSibling) {
      if (seam(n)) { to = Math.min(tree.length, n.to + 1); break }
    }
  }
  const result = project(state, tree, code, from, to)
  // Large unsplittable blocks (e.g. fences) occupy several pages.
  for (let p = Math.ceil(from / pageSize); p <= Math.floor((to - 1) / pageSize); p++)
    if (p === page || (p + 1) * pageSize <= to) index.pages.set(p, result)
  index.pages.set(page, result)
  return result
}

function project(state: EditorState, tree: Tree, code: readonly CodeTokenizer[], from: number, to: number): Stops {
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
  // A hard break consists of individual space tokens. Spaces inside
  // a marker's own separator instead belong to the prefix.
  const trailingSpaces = (row: Line) => {
    const spaces = / {2,}$/.exec(row.text)
    if (spaces) for (let i = row.from + spaces.index; i < row.to; i++) edge(i)
  }
  const text = (from: number, to: number) => state.doc.sliceString(from, to)
  let prefixEnd = -1, emphasisEnd = -1, throughQuote = 0
  const merged = new Set<number>()
  const lists: ListStart[] = []
  const html: { from: number, to: number, depth: number }[] = []
  const containers = new Set<number>(), literalRows = new Set<number>()
  // Inside a lazy quote, text after a definition marker resumes
  // quote styling after its separator. Plain definitions have no run.
  function definitionBody(end: number) {
    const row = state.doc.lineAt(end)
    if (!containers.has(row.from) || !quoteDepth(state.doc, tree, row)) return
    const next = end + /^[ \t]*/.exec(row.text.slice(end - row.from))![0].length
    if (next > end) { edge(end, -1); edge(next, 1) }
  }
  tree.iterate({ from, to, enter(n) {
    const { name, from, to } = n
    if (from < prefixEnd && to <= prefixEnd) return false
    // A literal or continued span can still contain the next line's
    // structural QuoteMark. Skip only the span's own delimiters.
    if (literalInline(n.node, state, tree)) return
    if (/^(?:Open|Code|Emphasis|Highlight|Strikethrough)Mark$/.test(name) &&
        n.node.parent && literalInline(n.node.parent, state, tree)) return false
    for (const part of continuedFormatting(state, n, tree)) {
      if (!part.open) add(part.end, part.to)
      if (part.from === from && part.open) lines(from, to, true)
    }
    if (name === "QuotedCodeText") add(Math.max(from, prefixEnd), to)
    else if (name === "OpenInlineNote") {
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
        // A multi-line comment owns its indentation and can resume
        // quoted text partway through the closing line.
        const first = tree.resolve(row.from, 1)
        if (first.name === "Comment" && first.from < row.from) {
          containers.add(row.from)
          add(first.to, row.to)
          trailingSpaces(row)
          continue
        }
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
      if (n.node.parent?.name !== "Document" && quoteDepth(state.doc, tree, state.doc.lineAt(from))) return
      lines(from, to)
      for (const tokenize of code) tokenize(state, n.node, edge)
      // A closing fence and its indent are a single stop. Language
      // tokens inside the block take precedence over list indentation.
      if (n.node.parent?.name === "Task") merged.add(from)
      const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number
      for (let i = first; i <= last; i++) {
        const start = state.doc.line(i).from
        containers.add(start)
        if (i !== first && lists.length) literalRows.add(start)
      }
      return false
    } else if (name === "CodeBlock") {
      const first = state.doc.lineAt(from)
      const last = state.doc.lineAt(to).number
      let fresh = true, prefix: ReturnType<typeof codePrefix> = null
      for (let i = first.number; i <= last; i++) {
        const row = state.doc.line(i)
        const content = Math.max(from, row.from + /^[ \t]*/.exec(row.text)![0].length)
        if (content === row.to) { fresh = true; continue }
        // Blank lines in a single CodeBlock restart the inline lexer.
        // A pending comment keeps the indentation token. A wiki label
        // also owns the opening brackets of the next row.
        const wiki = prefix?.marker === "[[" || prefix?.marker === "![["
        if (fresh && !wiki) {
          if (prefix?.marker === "%%") add(row.from, content)
          prefix = codePrefix(row.text.slice(content - row.from))
          if (prefix) edge(content + prefix.length)
          add(content, Math.min(to, row.to))
        } else {
          if (!fresh) edge(content)
          else if (wiki) {
            codeLabelStops(state.doc, row, add, edge)
            prefix = null
          }
          add(row.from, Math.min(to, row.to))
        }
        fresh = false
      }
      // On leaving indented code the editor still gives any partial
      // indent before the next paragraph or fence its own token.
      if (last < state.doc.lines) {
        const row = state.doc.line(last + 1)
        const indent = /^[ \t]+(?=\S)/.exec(row.text)
        if (indent) add(row.from, row.from + indent[0].length)
      }
      // A leading wiki or comment opener also gives the first text
      // after the block separator its own syntax stop. Don't make that
      // unrelated text a link or change its appearance.
      if (n.node.parent?.parent?.name !== "BlockComment" &&
          (prefix?.marker === "[[" || prefix?.marker === "![[" || prefix?.marker === "%%")) {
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
        const gap = /^[ \t]+/.exec(row.text.slice(to - row.from))?.[0].length ?? 1
        lists.push({ number: row.number, width: to - row.from + gap, to: n.node.parent!.to })
      }
      if (name === "QuoteMark" && !quoteStart(state.doc, n.node)) return
      const tail = row.text.slice(to - row.from)
      if (name === "HeaderMark" && (tail.startsWith("\t") ||
          n.node.parent!.from >= row.from && !headingStart(state.doc, n.node.parent!))) return
      add(name === "ListMark" ? row.from : from, row.to)
      if (tail.trim() && (name !== "QuoteMark" || !/^(?:[ \t>]*$|[ \t]*(?:`{3,}|~{3,}))/.test(tail)))
        trailingSpaces(row)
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
          if (name === "URL" && n.node.firstChild) return
          if (name === "URL" && /^<[A-Za-z][\w-]*\s/.test(target.raw)) {
            html.push({ from, to, depth: 0 })
            return false
          }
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
        if (name === "LinkReference" && !definitionContinuation.test(row.text)) break
        containers.add(row.from)
        add(row.from, row.from + (row.text.match(/^\s+/)?.[0].length ?? 0))
      }
    } else if (name === "Comment" || name === "CommentBlock") {
      const previous = n.node.prevSibling
      if (previous?.name === "Comment" && previous.to === from && state.doc.lineAt(from).to >= to &&
          text(to - 3, to) === "-->") merged.add(from)
      const end = name === "CommentBlock" ? text(from, to).indexOf("-->") : -1
      const line = state.doc.lineAt(from)
      const start = from + (from === line.from ? /^[ \t]*/.exec(line.text)![0].length : 0)
      lines(start, end < 0 ? to : from + end + 3, true)
      if (line.to < to && lists.length) {
        const last = state.doc.lineAt(to)
        for (let i = line.number + 1; i <= last.number; i++) literalRows.add(state.doc.line(i).from)
        if (lists.at(-1)!.to >= to) {
          add(to, last.to)
          trailingSpaces(last)
        }
      }
      return false
    } else if (name === "InlineComment" || name === "BlockComment") {
      if (name === "InlineComment") lines(from, to)
      else for (let i = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number; i <= last; i++) {
        const row = state.doc.line(i)
        add(commentStart(tree, row, from, to), Math.min(to, row.to))
      }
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
  listLines(state.doc, lists, containers, literalRows, add)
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
  return { parts, containers, from, to }
}

function search(parts: Token[], at: number, forward: boolean) {
  let low = 0, high = parts.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (forward ? parts[mid].to <= at : parts[mid].from < at) low = mid + 1
    else high = mid
  }
  // Short separators are skipped from outside. A caret already
  // inside one still moves to the edge of that token.
  if (forward) while (parts[low]?.skip && parts[low].from >= at) low++
  else while (parts[low - 1]?.skip && parts[low - 1].to <= at) low--
  const part = parts[forward ? low : low - 1]
  return forward && part?.through && part.from >= at ? part.through : forward ? part?.to : part?.from
}

function jump(right: boolean, extend: boolean): Command {
  return view => {
    if (view.composing) return false
    const { state } = view
    let tree = syntaxTree(state)
    const ranges = state.selection.ranges.map(r => {
      const forward = right === (view.textDirectionAt(r.head) === Direction.LTR)
      if (tree.length < r.head) tree = ensureSyntaxTree(state, r.head, Infinity) ?? tree
      let page = stops(state, tree, r.head)
      const { containers } = page
      let target = search(page.parts, r.head, forward)
      // A run of plain paragraphs has no stops. Advance through as many
      // pages as needed, including beyond CodeMirror's initial parse.
      while (target == null) {
        if (forward && page.to >= tree.length) {
          if (tree.length >= state.doc.length) break
          const next = ensureSyntaxTree(state, Math.min(state.doc.length, tree.length + Math.max(tree.length, pageSize)), Infinity)
          if (!next || next.length <= tree.length) break
          tree = next
        } else if (!forward && !page.from) break
        page = stops(state, tree, forward ? page.to : page.from - 1)
        target = search(page.parts, r.head, forward)
      }
      let head = target ?? (forward ? state.doc.length : 0)
      const line = state.doc.lineAt(r.head)
      // Within a sparse block, reach its edge before jumping out.
      if (forward && r.head < line.to && head > line.to || !forward && r.head > line.from && head < line.from) {
        for (let n = tree.resolve(line.to, -1); n.parent; n = n.parent) {
          if (n.name === "NoteDefinition" || containers.has(line.from) || n.name === "LinkReference" && n.from === line.from ||
            forward && /^#{1,6}(?: |$)/.test(line.text) && /^ATXHeading/.test(tree.resolve(line.from, 1).parent?.name ?? "")) {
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
