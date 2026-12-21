import { language } from "@codemirror/language"
import { MarkdownParser } from "@lezer/markdown"
import { Text, type EditorState, type Range } from "@codemirror/state"
import { BlockWrapper, Decoration, EditorView, WidgetType } from "@codemirror/view"
import { NodeWeakMap, type SyntaxNode, type Tree } from "@lezer/common"
import { Checkbox } from "./checkbox.js"
import { staticBlock } from "./static-block.js"
import { inlineHTML } from "./inline-editor.js"
import { passage, type CalloutReferences } from "./callout-text.js"

const reading = new WeakMap<MarkdownParser, MarkdownParser>()
function readingParser(source: MarkdownParser) {
  let parser = reading.get(source)
  if (parser) return parser
  // A rendered Setext heading consists of one title and an underline.
  // An underline after multiple lines of prose can be a rule or plain text.
  parser = source.configure({
    remove: ["SingleLineHeadings", "LineLinks", "PrefixedHTML", "ClosedHTML", "SetextHeading"],
    parseBlock: [{
      name: "RenderedHeading",
      parse(cx, line) {
        if (cx.parentType().name !== "Document") return false
        const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(cx.peekLine())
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

const parsed = new NodeWeakMap<{ text: Text, tree: Tree, depth: number, parser: unknown, dedented: Map<number, number> }>()
const hide = Decoration.replace({})
const blank = Decoration.line({ class: "cm-lp-callout-blank" })

// CM draws each line as a div. A browser selection crossing a rendered
// paragraph should include the extra line break a native <p> would add.
class ParagraphEnd extends WidgetType {
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument, end = doc.createElement("span")
    end.className = "cm-lp-paragraph-end"
    end.append(doc.createElement("br"))
    return end
  }
}
const paragraphEnd = Decoration.widget({ widget: new ParagraphEnd(), side: -1 })

// The title is separate from the body in a rendered callout. Parse that
// body with the host's actual Markdown grammar, without quote prefixes.
// Resolve positions back through line ends so missing '>' markers, tabs
// and nested callouts never imply a fixed source offset.
function bodyOf(node: SyntaxNode, state: EditorState, line: number, last: number, depth: number) {
  const source = state.facet(language)?.parser
  if (!source) return
  const parser = source instanceof MarkdownParser ? readingParser(source) : source
  const cached = parsed.get(node)
  if (cached?.depth === depth && cached.parser === parser && cached.text.lines === last - line) return cached
  const prefix = new RegExp("^(?:[ \\t]*> ?){1," + depth + "}")
  const rows: string[] = []
  for (let n = line + 1; n <= last; n++) rows.push(state.doc.line(n).text.replace(prefix, ""))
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
  const value = { text, tree, depth, parser, dedented }
  parsed.set(node, value)
  return value
}

class Rule extends WidgetType {
  toDOM(view: EditorView) {
    const hr = view.dom.ownerDocument.createElement("hr")
    hr.className = "cm-lp-callout-rule"
    return hr
  }
  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
}

type RenderChild = (node: SyntaxNode, from: number, to: number, depth: number) => boolean

export function calloutBody(node: SyntaxNode, state: EditorState, title: number, last: number, depth: number,
  ranges: Range<Decoration>[], wrappers: Range<BlockWrapper>[], refs: CalloutReferences, outer: number, child: RenderChild) {
  if (last === title) return ""
  const body = bodyOf(node, state, title, last, depth)
  if (!body) return " cm-lp-body cm-lp-body-start cm-lp-body-end"
  const { text, tree } = body
  const position = (pos: number) => {
    const line = text.lineAt(pos)
    return state.doc.line(title + line.number).to - (line.to - pos)
  }
  let hasContent = false, firstGap = false, lastGap = false, previousHeading = false
  const context: Body = { text, tree, state, title, ranges, position, merged: new Map() }
  let previous = 0, breakLine = 0
  let inset: { offset: number, bottom: number, list: string } | undefined
  let continuing = ""

  for (let part = tree.topNode.firstChild; part; part = part.nextSibling) {
    const { name, from, to } = part
    const first = text.lineAt(from).number, final = text.lineAt(to).number
    const physical = state.doc.line(title + first), end = state.doc.line(title + final).to
    const list = inset
    inset = undefined
    const resume = name === continuing && first === previous + 1
    continuing = ""
    for (let n = previous + 1; n < first; n++) ranges.push(blank.range(state.doc.line(title + n).from))
    previous = final
    if (name === "BlockComment" && text.line(first).from < from) {
      // A delimiter after prose does not open a multi-line comment in
      // rendered Markdown. A later delimiter on its own still does.
      for (let i = first + 1; i <= final; i++)
        if (/^\s*%%/.test(text.line(i).text)) ranges.push(blank.range(state.doc.line(title + i).from))
      continue
    }
    if (refs.definitions.has(title + first) || name === "LinkReference" || name === "BlockComment") {
      for (let n = first; n <= final; n++) ranges.push(blank.range(state.doc.line(title + n).from))
      continue
    }
    if (name === "Paragraph" && part.firstChild?.name === "BlockId" && part.firstChild.from === from) {
      ranges.push(blank.range(physical.from))
      continue
    }
    const heading = /^(ATX|Setext)Heading/.test(name)
    const lineBreak = (name === "Paragraph" || name === "HTMLBlock") && /^<w?br\s*\/?>\s*$/i.test(text.line(first).text)
    const html = name === "HTMLBlock" || part.firstChild?.from === from && part.firstChild.name.startsWith("HTML")
      ? state.facet(inlineHTML)[0]?.fragment(text.sliceString(from, to), name === "HTMLBlock") : undefined
    const continuation = !!breakLine && first === breakLine + 1
    if (lineBreak || continuation) breakLine = final
    const tight = resume || continuation || name === "NoteDefinition" || from > text.line(first).from && name === "Paragraph"
    const titleBlock = heading || !!html?.heading
    const gap = !hasContent || tight ? "0px" : titleBlock && !previousHeading ? "2.5em" : "1em"
    const spaced = !lineBreak && !continuation && name !== "HorizontalRule"
    if (html?.empty && !html.before && text.sliceString(from, from + 2) === "</") {
      ranges.push(blank.range(physical.from))
      continue
    }
    if (!hasContent) firstGap = spaced && (html?.before ?? true)
    previousHeading = titleBlock
    lastGap = spaced && (html?.after ?? true)
    hasContent = true
    const empty = name === "Paragraph" && part.firstChild?.name === "InlineComment" &&
      part.firstChild.from === from && part.firstChild.to === to
    if (first === final && (empty || html?.empty || heading && /^#+(?:\s+#+)?\s*$/.test(text.sliceString(from, to)))) {
      lastGap = false
      ranges.push(blank.range(physical.from))
      continue
    }
    if (name === "Blockquote" && list) {
      continuing = list.list
      wrappers.push(BlockWrapper.create({ tagName: "div", rank: 100 - depth, attributes: {
        class: "cm-lp-list-quote", style: "padding-inline-start:" + list.offset + "em;padding-block-end:" + (1 + list.bottom) + "em",
      } }).range(physical.from, Math.min(end, refs.limit)))
    }
    if (name === "Blockquote" && depth < 32 && child(part, position(from), end, depth + 1)) {
      // The child callout gets its own wrapper, disclosure and layout.
      if (!list && first > 1 && gap !== "0px") ranges.push(Decoration.line({ class: "cm-lp-before-callout" })
        .range(state.doc.line(title + first - 1).from))
      continue
    }
    if (name === "Blockquote" && depth < 32) {
      // A regular quote is another Markdown container. Give code fences,
      // tables and lists a local document without the extra quote prefix.
      for (let i = first; i <= final; i++) {
        const line = text.line(i), marker = /^[ \t]*> ?/.exec(line.text)
        if (marker) ranges.push(hide.range(position(line.from) - (body.dedented.get(i) ?? 0), position(line.from + marker[0].length)))
      }
      wrappers.push(BlockWrapper.create({ tagName: "div", rank: 99.5 - depth, attributes: {
        class: "cm-lp-quoted-body", style: "--lp-before:" + (list ? "0px" : gap),
      } }).range(physical.from, Math.min(end, refs.limit)))
      calloutBody(part, state, title + first - 1, title + final, depth + 1, ranges, wrappers, refs, outer, child)
      continue
    }
    let widget: WidgetType | undefined = name === "HorizontalRule" ? new Rule() : html?.widget
    if (!widget) for (const render of state.facet(staticBlock)) {
      widget = render(part, text, state)
      if (widget) break
    }
    if (widget) {
      wrappers.push(BlockWrapper.create({ tagName: "div", rank: 0, attributes: {
        class: "cm-lp-callout-block", style: "padding-block-start:" + gap,
      } }).range(physical.from, Math.min(end, refs.limit)))
      ranges.push(Decoration.replace({ widget, block: true, renderedLine: true }).range(physical.from, end))
      continue
    }

    part.cursor().iterate(ref => {
      if (ref.name === "FencedCode" || ref.name === "InlineCode" || ref.name === "CodeBlock") return false
      // Quoted hashes stay literal in the editor. Only the rendered
      // body applies Markdown's own heading and closing-hash rules.
      const title = /^(ATX|Setext)Heading([1-6])$/.exec(ref.name)
      if (title) {
        const row = text.lineAt(ref.from)
        const value = text.sliceString(ref.from, row.to)
        const atx = title[1] === "ATX"
        const from = ref.from + (atx ? /^#+[ \t]*/.exec(value)?.[0].length ?? 0 : 0)
        const suffix = atx ? /(?<=[ \t])#+[ \t]*$/.exec(value) : null
        const to = suffix ? Math.max(from, ref.from + value.slice(0, suffix.index).trimEnd().length) : row.to
        if (from > ref.from) ranges.push(hide.range(position(ref.from), position(from)))
        if (to < row.to) ranges.push(hide.range(position(to), position(row.to)))
        if (to > from) {
          const style = "cm-lp-heading cm-lp-h" + title[2]
          if (!passage(ranges, refs, outer, position(from), position(to), text.sliceString(from, to), style))
            ranges.push(Decoration.mark({ class: style }).range(position(from), position(to)))
        }
        return false
      }
      if (ref.name === "Paragraph" || ref.name === "Task" || ref.name === "NoteDefinition" ||
          ref.name === "HTMLBlock" && /^<br\s*\/?>\s*$/i.test(text.sliceString(ref.from, ref.to))) {
        const marker = ref.node.getChild("TaskMarker")
        let start = marker?.to ?? ref.from
        if (marker && text.sliceString(start, start + 1) === " ") start++
        if (start < ref.to && passage(ranges, refs, outer, position(start), position(ref.to), text.sliceString(start, ref.to))) {
          const line = text.lineAt(start)
          if (ref.to > line.to) context.merged.set(line.number, text.lineAt(ref.to).number)
        }
        return false
      }
    })
    inset = renderRows(part, gap, context)
    if (name === "Paragraph" && !lineBreak && (end < refs.end || refs.notes.length))
      ranges.push(paragraphEnd.range(end))
  }
  for (let n = previous + 1; n <= text.lines; n++) ranges.push(blank.range(state.doc.line(title + n).from))
  if (!hasContent) return ""
  return " cm-lp-body" + (firstGap ? " cm-lp-body-start" : "") + (lastGap ? " cm-lp-body-end" : "")
}

interface Body {
  text: Text
  tree: Tree
  state: EditorState
  title: number
  ranges: Range<Decoration>[]
  merged: Map<number, number>
  position(pos: number): number
}

// Decorations stay on the original lines so native selection and the
// copy buffer retain the right mapping through nested list markers.
function renderRows(part: SyntaxNode, gap: string, context: Body) {
  const { text, tree, state, title, ranges, position } = context
  const { name, from, to } = part
  const first = text.lineAt(from).number, final = text.lineAt(to).number
  const heading = /^(ATX|Setext)Heading/.test(name)
  const counters = new Map<number, number>()
  let priorQuote = 0, priorHeading = false, separate = false
  let inset: { offset: number, bottom: number, list: string } | undefined
  const next = part.nextSibling
  const quoted = next?.name === "Blockquote" && text.lineAt(next.from).number === final + 1
  for (let i = first; i <= final; i++) {
    const row = state.doc.line(title + i), line = text.line(i)
    const last = context.merged.get(i) ?? i
    const classes = ["cm-lp-callout-row"]
    const attributes: Record<string, string> = {}
    let before = i === first ? gap : separate || priorHeading ? "1em" : "0px"
    separate = false
    if (!line.text.trim() || name.startsWith("SetextHeading") && i === final ||
        name === "Blockquote" && /^(?:\s*>)+\s*$/.test(line.text)) {
      ranges.push(blank.range(row.from))
      separate = true
      continue
    }
    if (heading) classes.push("cm-lp-callout-heading")
    if (name === "Blockquote" || name === "OrderedList" || name === "BulletList") {
      // Look up the content, not the outer '>' or '-' token. A single
      // physical line can be part of a list within a quote or vice versa.
      const prefix = /^(?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=\s|$)))*[ \t]*/.exec(line.text)![0]
      const at = line.from + prefix.length
      let item: SyntaxNode | null = null, quote: SyntaxNode | null = null
      let quotes = 0, lists = 0, ends = 0
      priorHeading = false
      for (let p: SyntaxNode | null = tree.resolve(at, at === line.to ? -1 : 1); p; p = p.parent) {
        if (p.name === "Blockquote") { quote ??= p; quotes++ }
        if (/^(ATX|Setext)Heading/.test(p.name)) priorHeading = true
        if (p.name === "ListItem") {
          item ??= p
          lists++
          if (p.to <= text.line(last).to) ends++
        }
      }
      let marker = item?.getChild("ListMark")
      const delayed = marker && marker.to < line.from && item?.getChild("Task")?.from === at
      if (marker && !delayed && (marker.from < line.from || marker.to > line.to)) marker = null
      if (marker && i > first && !priorHeading) before = "0px"
      if (marker && at === line.to && item && item.to > line.to && item.getChild("Task")) {
        ranges.push(blank.range(row.from))
        continue
      }
      if (marker && lists > 1 && item?.parent?.from === marker.from &&
          item.parent.nextSibling?.name === "Paragraph") before = "1em"
      let start = line.from + /^[ \t>]*/.exec(line.text)![0].length
      // A nested ordered list can interrupt a paragraph only at 1.
      if (item && marker && lists > 1 && item.parent?.name === "OrderedList" &&
          !counters.has(item.parent.from) && parseInt(text.sliceString(marker.from, marker.to)) !== 1 &&
          item.parent.prevSibling?.name === "Paragraph" && text.lineAt(item.parent.from).number === text.lineAt(item.parent.prevSibling.to).number + 1) {
        marker = null
        lists--
        ends--
      }
      const listInset = lists ? 1.89 + (lists - 1) * (item?.parent?.parent?.parent?.name === item?.parent?.name ? 2.25 : 1.89) : 0
      const quoteInset = quotes * 1.625
      const quoteInList = quote && item && quote.from > item.from
      const offset = listInset + quoteInset
      let after = Math.max(0, ends) * .075
      if (item && last === final && quoted) {
        inset = { offset: listInset, bottom: after, list: name }
        after = 0
      }
      if (quote) {
        if (i > first && quotes > priorQuote) before = "1em"
        if (quoteInList && quote.from >= line.from && marker) before = "1em"
        if (quoteInList && quote.to <= line.to) after += 1
        classes.push("cm-lp-callout-quote")
        attributes.style = "--lp-quote:" + quoteInset + "em;--lp-quote-x:" + (quoteInList ? listInset : 0) + "em;"
      }
      priorQuote = quotes
      if (item && marker) {
        const task = item.getChild("Task")?.getChild("TaskMarker")
        if (!delayed) start = marker.to + /^[ \t]*/.exec(line.text.slice(marker.to - line.from))![0].length
        if (quoteInList) start = at
        const ordered = item.parent?.name === "OrderedList"
        if (ordered) {
          const index = item.parent!.from, number = counters.get(index) ?? parseInt(text.sliceString(marker.from, marker.to))
          attributes["data-lp-counter"] = number + "."
          counters.set(index, number + 1)
        }
        if (!delayed && task && task.from >= line.from && task.to <= line.to) {
          start = task.from
          const status = text.sliceString(task.from + 1, task.to - 1)
          const a = position(task.from), b = position(task.to)
          ranges.push(Decoration.replace({ widget: new Checkbox(status !== " ", state.readOnly, status.length) }).range(a, b))
          if (task.to < line.to && text.sliceString(task.to, task.to + 1) === " ") ranges.push(hide.range(b, b + 1))
          if (/^[xX]$/.test(status) && b < row.to)
            ranges.push(Decoration.mark({ class: "cm-lp-complete" }).range(b, row.to))
        } else if (!ordered) classes.push("cm-lp-callout-bullet")
      }
      if (start > line.from) ranges.push(hide.range(position(line.from), position(start)))
      if (item || quote) {
        classes.push("cm-lp-callout-item")
        attributes.style = (attributes.style ?? "") + "--lp-indent:" + offset + "em;--lp-marker:" +
          (quoteInList ? listInset : offset) + "em;--lp-top:" + (marker ? .075 : 0) + "em;--lp-bottom:" + after + "em;"
      }
    }
    attributes.style = (attributes.style ?? "") + "--lp-before:" + before
    ranges.push(Decoration.line({ class: classes.join(" "), attributes }).range(row.from))
    i = last
  }
  return inset
}

export const calloutBodyTheme = EditorView.baseTheme({
  ".cm-lp-callout-box.cm-lp-body": { paddingBlockEnd: ".75em" },
  ".cm-lp-callout-box.cm-lp-body > .cm-line.cm-lp-callout-title": { paddingBlockEnd: "0" },
  ".cm-lp-callout-box.cm-lp-body-end": { paddingBlockEnd: "1.75em" },
  ".cm-lp-callout-box.cm-lp-body-start > .cm-line.cm-lp-callout-title": { paddingBlockEnd: "1em" },
  ".cm-lp-list-quote": { paddingBlockStart: "1em" },
  ".cm-lp-list-quote > .cm-lp-callout-box.cm-lp-body": { paddingBlockEnd: ".75em" },
  ".cm-lp-list-quote > .cm-lp-callout-box > .cm-lp-quoted-body:last-child": { marginBlockEnd: "1em" },
  ".cm-lp-list-quote > .cm-lp-callout-box.cm-lp-body > .cm-line.cm-lp-callout-title": { paddingBlockEnd: "0" },
  ".cm-lp-callout-title .cm-lp-heading": { font: "inherit", letterSpacing: "inherit" },
  ".cm-lp-callout-box .cm-line.cm-lp-callout-blank.cm-lp-before-callout": {
    display: "block", overflow: "hidden", height: "1em", padding: "0",
  },
  ".cm-lp-quoted-body": { position: "relative", paddingBlockStart: "var(--lp-before)", paddingInlineStart: "1.625em" },
  ".cm-lp-quoted-body::before": {
    content: '""', position: "absolute", insetBlock: "var(--lp-before) 0", insetInlineStart: "0",
    borderInlineStart: "2px solid var(--cm-lp-interactive,#8a5cf5)",
  },
  ".cm-lp-callout-box .cm-line.cm-lp-callout-row": {
    paddingBlockStart: "var(--lp-before)", paddingInline: "0", textIndent: "0", margin: "0",
  },
  // Keep the zero-height box at its real document coordinate. A line
  // with display:none reports a top of zero and distorts CM's height
  // map for every line below a hidden definition or Setext underline.
  ".cm-lp-callout-box .cm-line.cm-lp-callout-blank": {
    visibility: "hidden", height: "0", lineHeight: "0", overflow: "hidden", padding: "0",
  },
  ".cm-lp-callout-box > .cm-line.cm-lp-before-callout": { paddingBlockEnd: "1em" },
  ".cm-lp-callout-box .cm-line:is(.cm-lp-callout-heading,.cm-lp-callout-item:has(.cm-lp-h2))": { lineHeight: "1" },
  ".cm-lp-callout-box .cm-line.cm-lp-callout-item": {
    paddingBlockStart: "calc(var(--lp-before) + var(--lp-top))", paddingBlockEnd: "var(--lp-bottom)",
    paddingInlineStart: "var(--lp-indent) !important", position: "relative",
  },
  ".cm-lp-callout-bullet::before": {
    content: '""', position: "absolute", insetInlineStart: "calc(var(--lp-marker) - 1em)",
    marginBlockStart: ".58em", width: ".34em", height: ".34em", borderRadius: "50%", background: "var(--cm-lp-faint,#888)",
  },
  ".cm-lp-callout-item[data-lp-counter]::before": {
    content: "attr(data-lp-counter)", position: "absolute", insetInlineEnd: "calc(100% - var(--lp-marker) + .35em)",
    color: "var(--cm-lp-muted,#888)",
  },
  ".cm-lp-callout-item input.cm-lp-task": { marginInline: "-1.5em .375em" },
  ".cm-lp-callout-item[data-lp-counter] input.cm-lp-task": { marginInlineStart: "0" },
  ".cm-lp-callout-box .cm-lp-callout-quote::after": {
    content: '""', display: "block", position: "absolute", insetBlock: "var(--lp-before) 0", insetInlineStart: "var(--lp-quote-x)",
    width: "var(--lp-quote)", pointerEvents: "none",
    background: "repeating-linear-gradient(to right, var(--cm-lp-interactive,#8a5cf5) 0 2px, transparent 2px 1.625em)",
  },
  "hr.cm-lp-callout-rule": { height: "2px", background: "var(--cm-lp-border,#8885)", margin: "0", border: "none" },
  ".cm-lp-callout-text": { whiteSpace: "normal", userSelect: "text" },
  ".cm-lp-paragraph-end": { display: "block", height: "0", lineHeight: "0", overflow: "hidden" },
  ".cm-lp-paragraph-end + img.cm-widgetBuffer": { display: "none" },
  ".cm-lp-callout-text [draggable=true]": { userSelect: "inherit" },
  ".cm-lp-callout-title": { "--cm-lp-strong-weight": "800" },
  ".cm-lp-callout-title:has(.cm-lp-image)": { display: "flex", alignItems: "flex-start" },
  ".cm-lp-callout-row .cm-lp-callout-text:has(.cm-lp-missing)": { display: "inline-block", width: "100%", verticalAlign: "bottom" },
  ".cm-lp-callout-text .cm-lp-image:has(.cm-lp-missing)": { display: "contents" },
  ".cm-lp-callout-text .cm-lp-image .cm-lp-missing": { display: "block", width: "auto", lineHeight: "inherit" },
  ".cm-lp-callout-text :is(b,strong)": { fontWeight: "var(--cm-lp-strong-weight,600)" },
  ".cm-lp-callout-text.cm-lp-heading .cm-lp-code": { fontSize: ".875em" },
  ".cm-lp-callout-text u": { color: "var(--cm-lp-accent,#9870ea)", fontWeight: "400" },
  ".cm-lp-callout-text mark u": { color: "inherit" },
  ".cm-lp-callout-text :is(code,kbd)": { color: "var(--cm-lp-text,inherit)" },
  ".cm-lp-callout-text kbd": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: ".875em", padding: ".1em .25em", borderRadius: "4px", backgroundColor: "light-dark(#fafafa,#232323)" },
  ".cm-lp-callout-note": { cursor: "pointer", color: "var(--cm-lp-accent,#9870ea)", fontWeight: "400" },
  ".cm-lp-callout-notes": { fontSize: ".875em", lineHeight: "1.5", paddingBlockEnd: "1rem", outline: "none" },
  ".cm-lp-callout-notes hr": { height: "2px", background: "var(--cm-lp-border,#8885)", margin: "0", border: 0 },
  ".cm-lp-callout-notes ol": { padding: "0", margin: "1rem 0 0" },
  ".cm-lp-callout-notes li": { marginInlineStart: "1.89em", paddingBlock: ".075em" },
  ".cm-lp-callout-notes p": { margin: "0" },
  ".cm-lp-callout-notes li::marker": { color: "var(--cm-lp-muted,#888)" },
  ".cm-lp-note-back": { display: "inline-block", marginInlineStart: "4px", cursor: "pointer", color: "var(--cm-lp-faint,#888)" },
  ".cm-lp-note-back:hover, .cm-lp-callout-note:hover": { textDecoration: "underline" },
})
