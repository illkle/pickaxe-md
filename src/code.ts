import { classHighlighter, highlightTree } from "@lezer/highlight"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { previewMode, previewSelection } from "./index.js"
import type { CoreFeature } from "./core.js"

const languages = new Map(Object.entries({
  js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript",
  py: "Python", python: "Python", html: "HTML", css: "CSS", json: "JSON", sql: "SQL",
}))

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
    button.textContent = label || "Copy"
    button.onclick = async () => {
      const start = view.state.doc.lineAt(view.posAtDOM(button)).to + 1
      try {
        await doc.defaultView!.navigator.clipboard.writeText(view.state.sliceDoc(start, start + this.length))
        button.textContent = "Copied"
      } catch {
        button.textContent = "Copy failed"
      }
      setTimeout(() => { button.textContent = label || "Copy" }, 1500)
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
      background: "light-dark(#fafafa,#232323)", paddingInline: "1.143em", paddingInlineEnd: "0", marginInline: "6px 2px",
    },
    ".cm-line.cm-lp-code-start": { borderStartStartRadius: "4px", borderStartEndRadius: "4px" },
    ".cm-line.cm-lp-code-end": { borderEndStartRadius: "4px", borderEndEndRadius: "4px" },
    ".cm-line.cm-lp-language": { position: "relative", textAlign: "end" },
    ".cm-lp-language button": { font: "12px system-ui, sans-serif", color: "inherit",
      position: "absolute", insetInlineEnd: "8px", top: "9px", zIndex: "1", border: 0, background: "none", cursor: "pointer" },
    ".cm-lp-language button:hover::after, .cm-lp-language button:focus-visible::after": { content: "' ⧉'" },
    ".cm-lp-language button:hover": { textDecoration: "underline" },
    ".cm-lp-fence": { color: "inherit" },
    ".cm-lp-code-line .tok-keyword": { color: "light-dark(#a32368,#f8a5d0)" },
    ".cm-lp-code-line .tok-number, .cm-lp-code-line .tok-bool": { color: "var(--cm-lp-accent,#986cde)" },
    ".cm-lp-code-line .tok-string": { color: "light-dark(#318741,#98ce82)" },
    ".cm-lp-code-line .tok-comment": { color: "var(--cm-lp-muted,#888)", fontStyle: "italic" },
    ".cm-lp-code-line .tok-operator": { color: "light-dark(#bb3333,#ed7070)" },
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
        const name = info ? state.sliceDoc(info.from, info.to) : ""
        const end = marks[1] ? state.doc.lineAt(marks[1].from).from - 1 : n.to
        const widget = new CopyCode(name, Math.max(0, end - line.to - 1))
        ranges.push(Decoration.replace({ widget }).range(mark.from, line.to))
      } else if (hide) ranges.push(Decoration.replace({}).range(mark.from, mark.to))
      if (!mark) highlightTree(tree, classHighlighter, (from, to, cls) => {
        if (cls !== "tok-monospace") ranges.push(Decoration.mark({ class: cls }).range(from, to))
      }, line.from, line.to)
      break
    }
  },
  decorate() {},
}
