import { classHighlighter, highlightTree, tagHighlighter, tags, type Highlighter } from "@lezer/highlight"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { previewMode, previewSelection } from "./index.js"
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

class CopyCode extends WidgetType {
  constructor(readonly label: string, readonly length: number) { super() }
  eq(other: CopyCode) { return this.label === other.label && this.length === other.length }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const button = doc.createElement("button")
    button.type = "button"
    button.setAttribute("aria-label", "Copy code")
    button.title = "Copy code"
    const label = languages.get(this.label.toLowerCase()) ?? this.label
    button.textContent = label
    button.onclick = async () => {
      const start = view.state.doc.lineAt(view.posAtDOM(button)).to + 1
      try {
        await doc.defaultView!.navigator.clipboard.writeText(view.state.sliceDoc(start, start + this.length))
        button.textContent = "Copied"
      } catch {
        button.textContent = "Copy failed"
      }
      setTimeout(() => { button.textContent = label }, 1500)
    }
    return button
  }
}

/** Inject the optional parser via core({codeLanguages}). */
export const codeBlocks: CoreFeature = {
  source: true,
  reveal: "never",
  theme: EditorView.baseTheme({
    ".cm-line.cm-lp-code-line": {
      direction: "ltr",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: ".875em",
      "--cm-lp-code-bg": "light-dark(#fafafa,#232323)", background: "var(--cm-lp-code-bg)", paddingInline: "1.143em", paddingInlineEnd: "0", marginInline: "6px 2px",
    },
    ".cm-line.cm-lp-code-start": { borderStartStartRadius: "4px", borderStartEndRadius: "4px" },
    ".cm-line.cm-lp-code-end": { borderEndStartRadius: "4px", borderEndEndRadius: "4px" },
    ".cm-line.cm-lp-language": { position: "relative", textAlign: "end" },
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
    ".cm-lp-fence": { color: "inherit" },
    ".cm-lp-code-line .tok-keyword": { color: "light-dark(#d53984,#fa99cd)" },
    ".cm-lp-code-line .tok-number": { color: "light-dark(#7852ee,#a882ff)" },
    ".cm-lp-code-line :is(.tok-string,.tok-string2)": { color: "light-dark(#08b94e,#44cf6e)" },
    ".cm-lp-code-line .tok-comment": { color: "var(--cm-lp-faint,#888)" },
    ".cm-lp-code-line .tok-operator": { color: "light-dark(#e93147,#fb464c)" },
    ".cm-lp-code-line .tok-variableName:not(.tok-definition)": { color: "light-dark(#00bfbc,#53dfdd)" },
    ".cm-lp-code-line .tok-propertyName": { color: "light-dark(#e0ac00,#e0de71)" },
  }),
  decorateLine(line, tree, ranges, _active, state) {
    const start = line.from + /^[ \t]*/.exec(line.text)![0].length
    for (let n: SyntaxNode | null = tree.resolve(start, 1); n; n = n.parent) {
      if (n.name === "CodeBlock") {
        // Indented code uses an inline code background. The original
        // whitespace and all the caret stops before it remain plain text.
        if (start < line.to) ranges.push(Decoration.mark({ class: "cm-lp-code" }).range(start, line.to))
        break
      }
      if (n.name !== "FencedCode") continue
      const marks = n.getChildren("CodeMark")
      const mark = marks.find(m => m.from >= line.from && m.to <= line.to)
      const block = n
      const hide = mark && previewMode(state) === "live" && !previewSelection(state).ranges.some(r => r.from <= block.to && r.to >= block.from)
      const label = hide && mark === marks[0]
      const classes = "cm-lp-code-line" + (mark ? " cm-lp-fence" : "") + (label ? " cm-lp-language" : "") +
        (n.from >= line.from ? " cm-lp-code-start" : "") + (n.to <= line.to ? " cm-lp-code-end" : "")
      ranges.push(Decoration.line({ class: classes }).range(line.from))
      if (label) {
        const info = n.getChild("CodeInfo")
        const name = info ? /^[\w+#-]*/.exec(state.sliceDoc(info.from, info.to))![0] : ""
        const end = marks[1] ? state.doc.lineAt(marks[1].from).from - 1 : n.to
        const widget = new CopyCode(name, Math.max(0, end - line.to - 1))
        ranges.push(Decoration.replace({ widget }).range(mark.from, line.to))
      } else if (hide) ranges.push(Decoration.replace({}).range(mark.from, mark.to))
      if (!mark) highlightTree(tree, codeHighlighter, (from, to, cls) => {
        if (cls === "tok-variableName" && state.sliceDoc(from, to) === "undefined") cls = "tok-atom"
        if (cls !== "tok-monospace") ranges.push(Decoration.mark({ class: cls }).range(from, to))
      }, line.from, line.to)
      break
    }
  },
  decorate() {},
}
