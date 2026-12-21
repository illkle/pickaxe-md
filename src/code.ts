import { countColumn, type EditorState, type Line, type Range } from "@codemirror/state"
import type { MarkdownConfig } from "@lezer/markdown"
import { classHighlighter, highlightTree, tagHighlighter, tags, type Highlighter } from "@lezer/highlight"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import { NodeProp, NodeWeakMap, type SyntaxNode, type Tree } from "@lezer/common"
import { codePrefix } from "./inline-tokens.js"
import { codeTokenEdges, externalDestination } from "./markers.js"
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

// Punctuation and whitespace form the gaps between highlighted tokens.
// Adjacent pieces of a string, including escapes, stay a single stop.
const codeMotion = codeTokenEdges.of((state, block, edge) => {
  const mount = block.tree?.prop(NodeProp.mounted)
  if (!mount?.overlay?.length) return
  const start = block.from + mount.overlay[0].from
  let end = -1, last = ""
  highlightTree(mount.tree, codeHighlighter, (from, to, cls) => {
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
    if (this.tree) highlightTree(this.tree, codeHighlighter, (from, to, cls) => {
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
const fenceSyntax: MarkdownConfig = {
  parseBlock: [{
    name: "EditorFence", before: "FencedCode",
    parse(cx, line) {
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
    },
  }],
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

/** Inject the optional parser via core({codeLanguages}). */
export const codeBlocks: CoreFeature = {
  syntax: fenceSyntax,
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
        if (content < line.to) ranges.push(Decoration.mark({ class: "cm-lp-code" }).range(content, line.to))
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
    for (let n: SyntaxNode | null = tree.resolve(start, 1); n; n = n.parent) {
      if (n.name === "CodeBlock") {
        indentedCode(state, line, start, n.from >= line.from, ranges)
        break
      }
      if (n.name !== "FencedCode") continue
      if (n.parent?.name === "Blockquote") break
      const marks = n.getChildren("CodeMark")
      const mark = marks.find(m => m.from >= line.from && m.to <= line.to)
      const block = n
      const inList = n.parent?.name === "ListItem" || n.parent?.name === "Task"
      const opening = inList ? block.from : state.doc.lineAt(block.from).from
      const hide = mark && marks.length > 1 && previewMode(state) === "live" &&
        !previewRanges(state).some(r => r.from <= block.to && r.to >= opening)
      const label = hide && mark === marks[0]
      const classes = "cm-lp-code-line" + (mark ? " cm-lp-fence" : "") + (label ? " cm-lp-language" : "") +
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
      if (!mark) highlightTree(tree, codeHighlighter, (from, to, cls) => {
        if (cls === "tok-variableName" && state.sliceDoc(from, to) === "undefined") cls = "tok-atom"
        if (cls !== "tok-monospace") ranges.push(Decoration.mark({ class: cls }).range(from, to))
      }, line.from, line.to)
      break
    }
  },
  decorate() {},
}
