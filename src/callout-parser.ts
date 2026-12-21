import { language } from "@codemirror/language"
import { MarkdownParser } from "@lezer/markdown"
import { Text, type EditorState } from "@codemirror/state"
import { NodeWeakMap, type SyntaxNode, type Tree } from "@lezer/common"
import { readingSyntax } from "./reading-syntax.js"
import { flowTags } from "./html-tags.js"

const bareItem = /^ {0,3}(?:[-+*]|1[.)])(?:[ \t]+(?:[-+*]|1[.)]))?[ \t]*$/
const reading = new WeakMap<MarkdownParser, MarkdownParser>()
function readingParser(source: MarkdownParser) {
  let parser = reading.get(source)
  if (parser) return parser
  // A rendered Setext heading consists of one title and an underline.
  // An underline after multiple lines of prose can be a rule or plain text.
  parser = source.configure({
    ...readingSyntax,
    parseBlock: [{
      name: "EmptyItem",
      endLeaf(_cx, line) { return line.indent < 4 && bareItem.test(line.text) },
    }, {
      name: "RenderedHeading", before: "HTMLBlock",
      parse(cx, line) {
        if (cx.parentType().name !== "Document") return false
        const underline = /^(=+|-+)$/.exec(cx.peekLine())
        if (!underline) return false
        const from = cx.lineStart + line.pos
        const body = cx.parser.parseInline(line.text.slice(line.pos), from)
        const type = underline[1][0] === "=" ? "SetextHeading1" : "SetextHeading2"
        cx.nextLine()
        const at = cx.lineStart + line.pos
        body.push(cx.elt("HeaderMark", at, at + underline[1].length))
        cx.addElement(cx.elt(type, from, cx.lineStart + line.text.length, body))
        cx.nextLine()
        return true
      },
    }],
  })
  reading.set(source, parser)
  return parser
}

interface ParsedBody {
  extended?: Text
  text: Text
  tree: Tree
  depth: number
  parser: unknown
  dedented: Map<number, number>
}
const bodies = new NodeWeakMap<ParsedBody>()
const tails = new NodeWeakMap<ParsedBody>()

// The title is separate from the body in a rendered callout. Parse that
// body with the host's actual Markdown grammar, without quote prefixes.
// Resolve positions back through line ends so missing '>' markers, tabs
// and nested callouts never imply a fixed source offset.
export function bodyOf(node: SyntaxNode, state: EditorState, line: number, last: number, depth: number) {
  const source = state.facet(language)?.parser
  if (!source) return
  const parser = source instanceof MarkdownParser ? readingParser(source) : source
  const parsed = depth ? bodies : tails
  const cached = parsed.get(node)
  // Lazy lines outside this node can change while the node is reused.
  const extended = depth <= 1 && state.doc.line(last).to > node.to ? state.doc : undefined
  if (cached?.depth === depth && cached.parser === parser && cached.extended === extended &&
      cached.text.lines === last - line) return cached
  const prefix = depth ? new RegExp("^(?:[ \\t]*> ?){1," + depth + "}") : null
  const rows: string[] = []
  for (let n = line + 1; n <= last; n++) {
    const raw = state.doc.line(n).text
    rows.push(prefix ? raw.replace(prefix, "") : raw)
  }
  // A quote on the next line of a list item belongs to that item even
  // without indentation. Handle both spellings through the same block
  // renderer, including nested callouts, tables and code. Only dedent
  // actual quote prefixes so apparent markers in code stay untouched.
  const dedented = new Map<number, number>()
  let text = Text.of(rows), tree = parser.parse(rows.join("\n"))
  if (rows.some(s => /^[ \t]+>/.test(s))) {
    tree.iterate({ enter(ref) {
      if (ref.name === "FencedCode" || ref.name === "CodeBlock") return false
      if (ref.name !== "Blockquote") return
      if (ref.node.parent?.name !== "ListItem") return false
      const first = text.lineAt(ref.from).number, final = text.lineAt(ref.to).number
      if (first === 1 || !rows[first - 2].trim() || !/^[ \t]+>/.test(rows[first - 1])) return false
      for (let i = first; i <= final; i++) {
        const n = /^[ \t]+(?=>)/.exec(rows[i - 1])?.[0].length
        if (n) dedented.set(i, n)
      }
      return false
    } })
    if (dedented.size) {
      // Text.of can share the input array. Shortening a line while
      // traversing the original tree would invalidate later positions.
      const clean = rows.map((row, i) => row.slice(dedented.get(i + 1) ?? 0))
      text = Text.of(clean)
      tree = parser.parse(clean.join("\n"))
    }
  }
  // A bare marker can introduce the next line. A tab-only soft break
  // and a non-empty whitespace line within HTML stay in that block.
  // Change only parser input, leaving all source offsets and text intact.
  if (rows.some(s => bareItem.test(s) || /^[ \t]+$/.test(s))) {
    const parts: string[] = []
    let pos = 0
    function substitute(at: number, char: string) {
      parts.push(text.sliceString(pos, at), char)
      pos = at + 1
    }
    for (let i = 1; i <= text.lines; i++) {
      const row = text.line(i)
      if (i > 1 && /^[ \t]+$/.test(row.text)) {
        for (let previous: SyntaxNode | null = tree.resolve(row.from - 1, -1); previous; previous = previous.parent) {
          if (previous.name === "HTMLBlock" || previous.name === "Paragraph" && row.text.includes("\t")) {
            substitute(row.from, "\u00a0")
            break
          }
        }
      }
      if (!bareItem.test(row.text) || i === text.lines) continue
      const next = text.line(i + 1).text
      if (!next.trim() || /^[ \t]*(?:>|#{1,6}\s|[-*+]\s|\d+[.)]\s|<|`{3}|~{3}|\|)/.test(next)) continue
      const marker = tree.resolve(row.from + row.text.search(/\S/), 1)
      if (marker.name === "ListMark" && marker.parent && marker.parent.to <= row.to) substitute(row.to, " ")
    }
    if (parts.length) tree = parser.parse(parts.join("") + text.sliceString(pos))
  }
  const value = { extended, text, tree, depth, parser, dedented }
  parsed.set(node, value)
  return value
}

// An editor quote can own a lazy line that starts a separate block
// when read as Markdown. Only the first block belongs to the rendered
// callout. Keep the entire source range for disclosure and editing.
export function lastBodyLine(doc: Text, title: number, last: number) {
  // A definition can open a callout inside one full indent. Reading
  // Markdown sees an indented code block starting on the title itself.
  if (/^(?: {4}|\t)/.test(doc.line(title).text)) return title - 1
  let lazy = false
  for (let n = title + 1; n <= last; n++) {
    const row = doc.line(n).text
    if (/^[ \t]*>/.test(row)) { lazy = false; continue }
    if (lazy && /^(?:-+|=+)$/.test(row)) return n - 2
    if (/^ {0,3}%%(?!%)(?!.*%%)/.test(row) || /^(?: {4}|\t)/.test(row) ||
        /^ {0,3}(?:[-+*](?:[ \t]|$)|1[.)](?:[ \t]|$)|#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|<!--)/.test(row) ||
        /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(row)) return n - 1
    const tag = /^ {0,3}<\/?([a-z][\w-]*)(?=[\s/>])/i.exec(row)?.[1]
    if (tag && flowTags.has(tag.toLowerCase())) return n - 1
    lazy = true
  }
  return last
}

// Resolve links and notes against the rendered paragraphs. A definition on the
// first body line is valid, whereas one immediately after prose is text.
// Both situations can have a different tree while the quote is edited.
export function calloutDefinitions(state: EditorState, outer: SyntaxNode, title: number, split: number, last: number) {
  const urls = new Map<string, string>()
  const footnotes = new Set<number>(), literal = new Set<number>()
  function collect(node: SyntaxNode, first: number, end: number, depth: number) {
    if (first >= end) return
    const body = bodyOf(node, state, first, end, depth)
    if (!body) return
    const { text, tree } = body
    tree.iterate({ enter({ name, node, from, to }) {
      if (name === "Blockquote" && depth < 32 && /^> ?\[![^\]]+\][+-]?(?:[ \t]|$)/.test(text.sliceString(from, text.lineAt(from).to))) {
        collect(node, first + text.lineAt(from).number, first + text.lineAt(to).number, depth + 1)
        return false
      }
      if (name === "NoteDefinition") {
        footnotes.add(first + text.lineAt(from).number)
        return false
      }
      if (/^(CodeBlock|FencedCode|HTMLBlock|CommentBlock|BlockComment)$/.test(name)) {
        const last = first + text.lineAt(to).number
        for (let n = first + text.lineAt(from).number; n <= last; n++) literal.add(n)
        return false
      }
      if (name !== "LinkReference") return
      const label = node.getChild("LinkLabel"), url = node.getChild("URL")
      if (label && url) {
        const id = text.sliceString(label.from + 1, label.to - 1).trim().toLowerCase()
        if (!urls.has(id)) urls.set(id, text.sliceString(url.from, url.to))
      }
      return false
    } })
  }
  for (let i = title + 1; i <= last; i++) {
    if (!/\]:|\^\[|\[\^/.test(state.doc.line(i).text)) continue
    collect(outer, title, split, 1)
    collect(outer, split, last, 0)
    break
  }
  return { urls, footnotes, literal }
}
