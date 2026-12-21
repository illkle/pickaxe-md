import { countColumn, type EditorState, type Line, type Range } from "@codemirror/state"
import type { BlockContext, Line as BlockLine, MarkdownConfig } from "@lezer/markdown"
import { classHighlighter, highlightTree, tagHighlighter, tags, type Highlighter } from "@lezer/highlight"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { NodeProp, NodeWeakMap, type SyntaxNode, type Tree } from "@lezer/common"
import { codeLabels, codePrefix } from "./inline-tokens.js"
import { longCode } from "./long-code.js"
import { reading } from "./reading-syntax.js"
import { quotedCode } from "./quoted-code.js"
import { codeTokenEdges, conceal, externalDestination } from "./markers.js"
import { staticBlock } from "./static-block.js"
import { previewMode, previewRanges } from "./index.js"
import type { CoreFeature } from "./core.js"

const languages = new Map(Object.entries({
  js: "JavaScript", javascript: "JavaScript", node: "JavaScript", jsx: "JSX",
  ts: "TypeScript", typescript: "TypeScript", tsx: "TypeScript-JSX",
  python: "Python", html: "HTML", css: "CSS", json: "JSON", json5: "JSON", sql: "SQL",
  sass: "Sass", scss: "SCSS", less: "LESS", markdown: "Markdown", php: "PHP",
  xml: "XML", http: "HTTP", yaml: "YAML", yml: "YAML", toml: "TOML", ini: "Properties files",
  sh: "Shell", bash: "Shell", zsh: "Shell", shell: "Shell", powershell: "PowerShell",
  go: "Go", rust: "Rust", java: "Java", swift: "Swift", kotlin: "Kotlin", dart: "Dart",
  c: "C", cpp: "C++", "c++": "C++", "c#": "C#", cs: "C#", csharp: "C#", "f#": "F#",
  objc: "Objective-C", "objective-c": "Objective-C", dockerfile: "Dockerfile", nginx: "Nginx",
  rb: "Ruby", ruby: "Ruby", lua: "Lua", haskell: "Haskell", scala: "Scala",
}))

// Keep Lezer's language-specific highlighting. A few finer distinctions
// are lost by the default mapping to generic keyword and operator classes.
const tokens = tagHighlighter([
  { tag: tags.null, class: "tok-atom" },
  { tag: tags.derefOperator, class: "tok-punctuation" },
  { tag: tags.function(tags.punctuation), class: "tok-operator" },
  { tag: tags.special(tags.brace), class: "tok-string2" },
])
const codeHighlighter: Highlighter = { style: tags => tokens.style(tags) ?? classHighlighter.style(tags) }

// Lezer groups "yield*" into one keyword, even while recovering from
// a missing yield. Keep the operator separate without splitting the star
// in a generator declaration, import, or export.
function highlightCode(tree: Tree, emit: (from: number, to: number, classes: string) => void,
  start = 0, end = tree.length) {
  highlightTree(tree, codeHighlighter, (from, to, cls) => {
    if (cls === "tok-keyword") {
      const last = tree.resolveInner(to, -1)
      if (last.from >= from && last.from < to && last.name === "Star" && last.parent?.name === "YieldExpression") {
        if (from < last.from) emit(from, last.from, cls)
        emit(last.from, to, "tok-operator")
        return
      }
    }
    emit(from, to, cls)
  }, start, end)
}

// Punctuation and whitespace form the gaps between highlighted tokens.
// Adjacent pieces of a string, including escapes, stay a single stop.
const codeMotion = codeTokenEdges.of((state, block, edge) => {
  const mount = block.tree?.prop(NodeProp.mounted)
  if (!mount?.overlay?.length) return
  const start = block.from + mount.overlay[0].from
  let end = -1, last = ""
  highlightCode(mount.tree, (from, to, cls) => {
    const text = state.doc.sliceString(start + from, start + to)
    if (cls === "tok-monospace" || cls === "tok-punctuation" && text !== "..." || cls === "tok-operator" && text === ":") return
    // Error recovery can attach whitespace to a name. Inside a template
    // the space after an interpolation also separates the next run.
    if (cls === "tok-variableName") to = from + text.trimEnd().length
    if (cls === "tok-string2" && from === end && state.sliceDoc(start + from - 1, start + from) === "}")
      from = to - text.trimStart().length
    if (from >= to) return
    const kind = cls === "tok-string2" ? "tok-string" : cls
    if (from !== end || last !== kind) {
      if (end >= 0) edge(start + end)
      edge(start + from)
    }
    end = to
    last = kind
  })
  if (end >= 0) edge(start + end)
})

function copyButton(doc: Document, label: string, value: (button: HTMLButtonElement) => string) {
  const button = doc.createElement("button")
  button.type = "button"
  button.setAttribute("aria-label", "Copy code")
  button.title = "Copy code"
  button.textContent = label
  button.onclick = async () => {
    try {
      await doc.defaultView!.navigator.clipboard.writeText(value(button))
      button.textContent = "Copied"
    } catch {
      button.textContent = "Copy failed"
    }
    setTimeout(() => { button.textContent = label }, 1500)
  }
  return button
}

class CopyCode extends WidgetType {
  constructor(readonly label: string, readonly length: number) { super() }
  eq(other: CopyCode) { return this.label === other.label && this.length === other.length }
  toDOM(view: EditorView) {
    return copyButton(view.dom.ownerDocument, languages.get(this.label.toLowerCase()) ?? this.label, button => {
      const start = view.state.doc.lineAt(view.posAtDOM(button)).to + 1
      return view.state.sliceDoc(start, start + this.length).replace(/\r?\n$/, "")
    })
  }
}

// A callout presents a static code block. It uses its own text offsets
// because the Markdown document contains a quote prefix on every line.
class StaticCode extends WidgetType {
  constructor(readonly code: string, readonly offset: number, readonly tree?: Tree) { super() }
  ignoreEvent(event: Event) { return event.type !== "contextmenu" }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument, pre = doc.createElement("pre"), code = doc.createElement("code")
    pre.className = "cm-lp-code-line cm-lp-language"
    let pos = 0
    if (this.tree) highlightCode(this.tree, (from, to, cls) => {
      if (cls === "tok-monospace") return
      const start = from - this.offset, end = to - this.offset
      if (start > pos) code.append(this.code.slice(pos, start))
      const span = doc.createElement("span")
      span.className = cls
      span.textContent = this.code.slice(start, end)
      code.append(span)
      pos = end
    }, this.offset, this.offset + this.code.length)
    if (this.code) code.append(this.code.slice(pos) + "\n")
    pre.append(code, copyButton(doc, "", () => this.code))
    return pre
  }
}

// Losing editor focus when a native drag starts in a rendered code
// block must not replace the DOM containing either selection endpoint.
const renderedCode = new NodeWeakMap<StaticCode>()
const nestedCode = staticBlock.of((node, text) => {
  if (node.name !== "FencedCode" && node.name !== "CodeBlock") return
  const cached = renderedCode.get(node)
  if (cached) return cached
  if (node.name === "CodeBlock") {
    const raw = text.sliceString(text.lineAt(node.from).from, node.to)
    const code = new StaticCode(raw.replace(/^(?: {4}|\t)/gm, ""), 0)
    renderedCode.set(node, code)
    return code
  }
  const from = Math.min(node.to, text.lineAt(node.from).to + 1)
  const close = node.getChildren("CodeMark")[1]
  const to = close ? Math.max(from, text.lineAt(close.from).from - 1) : node.to
  const code = new StaticCode(text.sliceString(from, to), from - node.from, node.toTree())
  renderedCode.set(node, code)
  return code
})

// An incomplete fence is still editable source. A closing fence has
// to align with the opening one, except immediately after a list marker,
// where any additional indentation is allowed. Keep CodeText contiguous
// so language parsers see the same source offsets as the editor.
function parseFence(cx: BlockContext, line: BlockLine) {
  if (line.next !== 96 && line.next !== 126 && line.next !== 91) return false
  const parent = cx.parentType().name
  if (parent !== "Document" && parent !== "ListItem") return false
  const prefix = line.text.slice(0, line.pos)
  if (prefix.includes(">")) return false
  const item = parent === "ListItem" && !!prefix.trim()
  const task = item && /^\[.\][ \t]+/.exec(line.text.slice(line.pos))
  const at = line.pos + (task ? task[0].length : 0)
  const match = /^(`{3,}|~{3,})(.*)$/.exec(line.text.slice(at))
  if (!match) return false
  if (parent === "ListItem" && !item && line.indent >= 4 && !cx.parentType(0).prop(reading) &&
      (!indentToken.test(prefix) || afterLazy.get(cx) === cx.lineStart)) {
    if (match[1].startsWith("`") && !match[2].includes("`")) return longCode(cx, line, match[1].length, true)
    const start = cx.lineStart + line.pos
    cx.addElement(cx.elt("Paragraph", start, start + line.text.length - line.pos,
      cx.parser.parseInline(line.text.slice(line.pos), start)))
    cx.nextLine()
    return true
  }
  if (match[2].includes("`")) {
    // A backtick in the info string makes even a tilde opener prose.
    if (match[1][0] !== "~" || task) return false
    const start = cx.lineStart + at
    cx.addElement(cx.elt("Paragraph", start, cx.lineStart + line.text.length,
      cx.parser.parseInline(line.text.slice(at), start)))
    cx.nextLine()
    return true
  }
  const indent = countColumn(/^[ \t]*/.exec(prefix)![0], 4)
  const marker = cx.lineStart + line.pos, from = cx.lineStart + at
  const nodes = [cx.elt("CodeMark", from, from + match[1].length)]
  const info = match[2].trim()
  let to = cx.lineStart + line.text.length
  if (info) {
    const start = from + match[1].length + match[2].indexOf(info)
    nodes.push(cx.elt("CodeInfo", start, start + info.length))
  }
  const body = to + 1
  let closed = false
  while (cx.nextLine()) {
    const end = /^([ \t]*)(`{3,}|~{3,}) *$/.exec(line.text)
    if (end && end[2].startsWith(match[1])) {
      const width = countColumn(end[1], 4)
      if (width === indent || item && width > indent) {
        if (to > body) nodes.push(cx.elt("CodeText", body, to))
        closed = true
        const close = cx.lineStart + end[1].length
        nodes.push(cx.elt("CodeMark", close, close + end[2].length))
        to = cx.lineStart + line.text.length
        cx.nextLine()
        break
      }
    }
    to = cx.lineStart + line.text.length
  }
  if (!closed && to > body) nodes.push(cx.elt("CodeText", body, to))
  const fence = cx.elt("FencedCode", from, to, nodes)
  cx.addElement(task ? cx.elt("Task", marker, to, [cx.elt("TaskMarker", marker, marker + 3), fence]) : fence)
  return true
}

const indentToken = /^(?:\t|    )* {0,3}$/
const afterLazy = new WeakMap<BlockContext, number>()
const fenceSyntax: MarkdownConfig = {
  parseBlock: [{
    name: "EditorFence", before: "FencedCode",
    parse: parseFence,
    leaf(cx) {
      if (cx.parentType().name !== "ListItem" || cx.parentType(0).prop(reading)) return null
      for (let i = 1; i < cx.depth; i++) if (cx.parentType(i).name === "Blockquote") return null
      return {
        nextLine(cx, line, leaf) {
          if (line.baseIndent) return false
          // Lezer keeps a lazy paragraph inside the list. Its next
          // indent, however, can no longer introduce a list fence.
          if (line.indent < 4) {
            afterLazy.set(cx, cx.lineStart + line.text.length + 1)
            return false
          }
          // With a wide list marker, an aligned fence can be indented
          // four columns yet still fall short of the label. Lezer skips
          // normal paragraph interrupts on such lines.
          if (afterLazy.get(cx) === cx.lineStart || !indentToken.test(line.text.slice(0, line.pos)) ||
              !/^(?:`{3,}|~{3,})[^`]*$/.test(line.text.slice(line.pos))) return false
          if (!leaf.parsers.some(p => p.finish(cx, leaf)))
            cx.addLeafElement(leaf, cx.elt("Paragraph", leaf.start, leaf.start + leaf.content.length,
              cx.parser.parseInline(leaf.content, leaf.start)))
          return parseFence(cx, line)
        },
        finish: () => false,
      }
    },
  }],
}

// A fence below a wide list marker may close that list even though
// the parser still sees the preceding item while consuming the fence.
function listFence(state: EditorState, block: SyntaxNode) {
  const parent = block.parent
  if (parent?.name === "Task") return true
  if (parent?.name !== "ListItem") return false
  const mark = parent.getChild("ListMark")
  if (!mark) return false
  const opening = state.doc.lineAt(block.from)
  if (mark.from >= opening.from) return true
  const marker = state.doc.lineAt(mark.from)
  const indent = state.doc.sliceString(opening.from, block.from)
  const width = mark.to - marker.from + /^[ \t]*/.exec(marker.text.slice(mark.to - marker.from))![0].length
  return countColumn(indent, 4) >= width
}

// The first label is already open and only its trailing brackets and
// alias separator disappear. Following labels have their own opener.
function continuedLabels(state: EditorState, line: Line, embed: boolean, ranges: Range<Decoration>[]) {
  const selection = previewRanges(state)
  let first = true
  for (const label of codeLabels(line.text)) {
    const from = line.from + (first ? 0 : label.from), to = line.from + label.to
    if ((!first || !embed) && !selection.some(r => r.from <= to && r.to >= from)) {
      if (first && label.pipe >= 0) ranges.push(Decoration.replace({}).range(line.from + label.pipe, line.from + label.pipe + 1))
      const open = first ? from : line.from + (label.pipe < 0 ? label.start : label.pipe + 1)
      conceal(ranges, from, open, line.from + label.end, to)
    }
    first = false
  }
}

// The first token can carry its own style and padding. The whitespace
// before it and the following lines are ordinary, literal code.
function indentedCode(state: EditorState, line: Line, start: number, first: boolean, ranges: Range<Decoration>[]) {
  function part(from: number, to: number, style = "", attributes?: Record<string, string>) {
    if (from < to) ranges.push(Decoration.mark({ class: "cm-lp-code" + style, attributes }).range(from, to))
  }
  const text = line.text.slice(start - line.from)
  const token = first && codePrefix(text)
  if (!token) return part(start, line.to)

  const { marker, length } = token, end = start + length
  const source = previewMode(state) === "source"
  if (marker === "url") {
    const url = externalDestination(text.slice(0, length), "auto")
    part(start, end, " cm-lp-destination", url ? { "data-lp-url": url, ...(source ? { "data-lp-editing": "" } : {}) } : undefined)
    return part(end, line.to)
  }

  const canHide = marker === "[[" && !text.startsWith("[[]]") || marker === "%%" || marker === "\\"
  const note = marker === "[^" || marker === "^[" ? " cm-lp-code-note" : ""
  const joined = marker === "%%" || marker === "[^"
  const from = marker === "\\" ? line.from : start
  if (canHide && !source && !previewRanges(state).some(r => r.from <= line.to && r.to >= from)) {
    const hidden = Decoration.replace(end === line.to ? { previewEmptyMark: true } : { previewPrefix: true })
    ranges.push(hidden.range(start, end))
  } else part(start, end, note + (joined ? " cm-lp-code-token" : "") + (marker === "%%" ? "" : " cm-lp-mark"))
  part(end, line.to, note + (joined ? " cm-lp-code-rest" : "") + (marker === "[^" ? " cm-lp-code-ref" : ""))
}

const code = Decoration.mark({ class: "cm-lp-code" })
const raw = Decoration.mark({ class: "cm-lp-code cm-lp-raw-code" })
const punctuation = Decoration.mark({ class: "cm-lp-mark" })

/** Inject the optional parser via core({codeLanguages}). */
export const codeBlocks: CoreFeature = {
  syntax: [fenceSyntax, quotedCode],
  source: true,
  reveal: "never",
  theme: [nestedCode, codeMotion, EditorView.baseTheme({
    ".cm-lp-code.cm-lp-code-note": { fontSize: ".8em", verticalAlign: "text-top" },
    ".cm-lp-code.cm-lp-code-ref": { color: "var(--cm-lp-muted,#888)" },
    ".cm-lp-code.cm-lp-code-token": { paddingInline: "0", borderRadius: "4px 0 0 4px" },
    ".cm-lp-code.cm-lp-code-rest": { paddingInline: "0", borderRadius: "0" },
    ".cm-line.cm-lp-code-line": {
      direction: "ltr",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: ".875em",
      "--cm-lp-code-bg": "light-dark(#fafafa,#232323)", background: "var(--cm-lp-code-bg)", paddingInline: "1.143em", paddingInlineEnd: "0", marginInline: "6px 2px",
    },
    ".cm-line.cm-lp-code-line.cm-lp-list-code": {
      paddingInline: "0", textIndent: "0", paddingBlock: "0 .075em", tabSize: "var(--cm-lp-tab,2.25em)",
    },
    ".cm-lp-code-line.cm-lp-list-code .cm-lp-indent": { width: "auto", tabSize: "inherit" },
    ".cm-lp-list-code .cm-lp-marker-space": {
      fontFamily: 'var(--cm-lp-text-font, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif)',
      fontSize: "calc(1em / .875)", lineHeight: "1.5",
    },
    ".cm-line.cm-lp-code-start": { borderStartStartRadius: "4px", borderStartEndRadius: "4px" },
    ".cm-line.cm-lp-code-end": { borderEndStartRadius: "4px", borderEndEndRadius: "4px" },
    ".cm-lp-language": { position: "relative" },
    ".cm-lp-language button": {
      font: "12px/18px system-ui, sans-serif", color: "var(--cm-lp-muted,#888)",
      position: "absolute", insetInlineEnd: "6px", top: "6px", zIndex: "1", border: 0, background: "none",
      borderRadius: "4px", padding: "4px 8px", cursor: "pointer",
    },
    ".cm-lp-language button:empty": { width: "32px", height: "29px" },
    ".cm-lp-language button:empty::after": {
      content: '""', display: "block", width: "9px", height: "9px", margin: "2px 0 0 4px",
      borderRadius: "2px", border: "1.5px solid", boxShadow: "-3px -3px 0 -1px var(--cm-lp-code-bg), -3px -3px",
    },
    ".cm-lp-language button:is(:hover,:focus-visible)": { backgroundColor: "light-dark(#0001,#fff1)" },
    ".cm-lp-callout-block pre.cm-lp-code-line": {
      padding: ".75em 1em", margin: "0", whiteSpace: "pre-wrap", overflowX: "auto", borderRadius: "4px",
      textAlign: "start", font: "inherit", direction: "ltr", "--cm-lp-code-bg": "light-dark(#fafafa,#232323)",
      backgroundColor: "var(--cm-lp-code-bg)",
    },
    ".cm-lp-callout-block pre.cm-lp-code-line:has(> code:empty)": { minHeight: "2.375em", boxSizing: "border-box" },
    ".cm-lp-callout-block code": { font: ".875em/1.5 ui-monospace, SFMono-Regular, Menlo, monospace" },
    ".cm-lp-callout-block pre button": { userSelect: "none" },
    ".cm-lp-callout-block pre:not(:hover,:focus-within) button": { opacity: "0" },
    ".cm-lp-fence": { color: "inherit" },
    ".cm-lp-code-line .tok-keyword": { color: "light-dark(#d53984,#fa99cd)" },
    ".cm-lp-code-line .tok-number": { color: "light-dark(#7852ee,#a882ff)" },
    ".cm-lp-code-line :is(.tok-string,.tok-string2)": { color: "light-dark(#08b94e,#44cf6e)" },
    ".cm-lp-code-line .tok-comment": { color: "var(--cm-lp-faint,#888)" },
    ".cm-lp-code-line .tok-operator": { color: "light-dark(#e93147,#fb464c)" },
    ".cm-lp-code-line .tok-variableName:not(.tok-definition)": { color: "light-dark(#00bfbc,#53dfdd)" },
    ".cm-lp-code-line .tok-propertyName": { color: "light-dark(#e0ac00,#e0de71)" },
  })],
  decorateLine(line, tree, ranges, active, state) {
    // In a quote, the editor treats each fenced line as inline code.
    // The quote prefix retains ordinary width and is editable per line.
    const quote = /^[ \t>]*>[ \t>]*/.exec(line.text)?.[0]
    if (quote) {
      for (let n: SyntaxNode | null = tree.resolve(line.to, -1); n; n = n.parent) {
        if (n.name !== "FencedCode" || n.parent?.name !== "Blockquote") continue
        const content = line.from + quote.length
        if (content < line.to) ranges.push(code.range(content, line.to))
        if (n.from < line.from) {
          const show = active || previewMode(state) === "source"
          const mark = Decoration.mark({ class: show ? "cm-lp-mark" : "cm-lp-quote-hidden" })
          for (const token of quote.matchAll(/>/g)) {
            const at = line.from + token.index
            ranges.push(mark.range(at, at + 1))
          }
        }
        return
      }
    }
    const prefix = /^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+(?:\[.\][ \t]+)?(?=`{3,}|~{3,}))?/.exec(line.text)![0]
    const start = line.from + prefix.length
    // A closing %% belongs to the preceding comment in the syntax
    // tree. When it doubles as the first code token, include it here.
    const pos = line.text.startsWith("%%", prefix.length) && start + 2 < line.to ? start + 2 : start
    for (let n: SyntaxNode | null = tree.resolve(pos, 1); n; n = n.parent) {
      if (n.name === "CodeBlock") {
        // One Lezer CodeBlock can contain several indented paragraphs.
        // A blank line allows a fresh opener except in a wiki label.
        const resumed = n.from < line.from && !state.doc.line(line.number - 1).text.trim()
        const previous = resumed ? codePrefix(state.doc.lineAt(n.from).text.trimStart())?.marker : null
        const wiki = previous === "[[" || previous === "![["
        if (wiki && previewMode(state) === "live") {
          continuedLabels(state, line, previous === "![[", ranges)
        }
        indentedCode(state, line, start, n.from >= line.from || resumed && !wiki, ranges)
        break
      }
      if (n.name !== "FencedCode") continue
      if (n.parent?.name === "Blockquote") break
      const marks = n.getChildren("CodeMark")
      const mark = marks.find(m => m.from >= line.from && m.to <= line.to)
      const block = n
      const inList = listFence(state, block)
      const first = state.doc.lineAt(block.from)
      const before = first.text.slice(0, block.from - first.from)
      const marker = inList && /^[ \t]*(?:[-*+]|\d+[.)]) /.exec(before)
      const opening = !inList ? first.from : marker && n.parent?.name === "ListItem" ?
        first.from + marker[0].length : block.from
      if (mark && mark === marks[0] && inList && !before.trim() && previewMode(state) === "live") {
        const rest = / *$/.exec(before)![0].length % 4
        if (rest) ranges.push(Decoration.mark({ class: "cm-lp-partial-indent" }).range(block.from - rest, block.from))
      }
      const hide = mark && marks.length > 1 && previewMode(state) === "live" &&
        !previewRanges(state).some(r => r.from <= block.to && r.to >= opening)
      const label = hide && mark === marks[0]
      const classes = "cm-lp-code-line" + (inList ? " cm-lp-list-code" : "") + (mark ? " cm-lp-fence" : "") + (label ? " cm-lp-language" : "") +
        (n.from >= line.from ? " cm-lp-code-start" : "") + (marks[1] && n.to <= line.to ? " cm-lp-code-end" : "")
      ranges.push(Decoration.line({ class: classes }).range(line.from))
      if (label) {
        const info = n.getChild("CodeInfo")
        const name = info ? /^[\w+#-]*/.exec(state.sliceDoc(info.from, info.to))![0] : ""
        const end = marks[1] ? state.doc.lineAt(marks[1].from).from - 1 : n.to
        const widget = new CopyCode(name, Math.max(0, end - line.to - 1))
        // The label belongs at the far edge. Keep an independent hidden
        // fence at the left so clicks and vertical motion can reach both ends.
        ranges.push(Decoration.replace({}).range(opening, line.to),
          Decoration.widget({ widget, side: -1 }).range(line.to))
      } else if (hide) ranges.push(Decoration.replace({}).range(line.from, line.to))
      if (!mark) highlightCode(tree, (from, to, cls) => {
        if (cls === "tok-variableName" && state.sliceDoc(from, to) === "undefined") cls = "tok-atom"
        if (cls !== "tok-monospace") ranges.push(Decoration.mark({ class: cls }).range(from, to))
      }, line.from, line.to)
      break
    }
  },
  decorate(node, state, ranges) {
    if (node.name !== "QuotedCodeText") return
    const { from, to } = node, parent = node.node.parent, close = node.node.getChild("CodeMark")
    const heading = parent?.name.startsWith("ATX") ? parent : null
    const active = previewMode(state) === "source" || previewRanges(state).some(r => r.from <= to && r.to >= (heading?.from ?? from))
    if (heading && active) {
      // Keep the marker and title separate so both inherit the heading
      // size, regardless of the order of the installed features.
      ranges.push(raw.range(heading.from, from), raw.range(from, to))
      return
    }
    const end = close?.from ?? to
    if (end > from) ranges.push(code.range(from, end))
    if (close) {
      if (active) ranges.push(raw.range(end, to), punctuation.range(end, to))
      else {
        const open = parent?.from ?? from
        conceal(ranges, open, open, end, to)
      }
    }
  },
}
