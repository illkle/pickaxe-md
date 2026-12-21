import { language } from "@codemirror/language"
import { ViewPlugin, type EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { inlineEditor, inlineHTML, owner } from "./inline-editor.js"
import { markdownMarker } from "./paste.js"
import { inlineParser, portableText, renderText, type TextReferences } from "./rendered-text.js"
import { copyBlock } from "./static-block.js"

// Copy the fragment in isolation. Reading the editor DOM would include
// buttons, omit folded sections, and depend on where the caret happened
// to reveal punctuation. Only the plain and Markdown formats are lossless.
function asHTML(view: EditorView, input: string) {
  const { state } = owner(view), doc = view.dom.ownerDocument
  const root = doc.createElement("div")
  const parser = state.facet(language)?.parser ?? inlineParser
  const html = state.facet(inlineHTML)[0]
  const urls = new Map<string, string>()
  const definitions = new Map<string, string>(), ids = new Map<string, number>(), notes: string[] = []
  const refs: TextReferences = {
    urls,
    note(label, inline) {
      if (inline) return notes.push(label)
      const id = label.toLowerCase(), body = definitions.get(id)
      if (body == null) return
      const old = ids.get(id)
      if (old) return old
      const index = notes.push(body)
      ids.set(id, index)
      return index
    },
  }

  function inline(parent: HTMLElement, value: string, resolve = true) {
    const fragment = doc.createElement("span")
    renderText(fragment, value, html, undefined, resolve ? refs : undefined)
    portableText(fragment, true)
    parent.append(...Array.from(fragment.childNodes))
  }

  function blocks(parent: HTMLElement, text: string, depth: number) {
    if (depth > 32) { parent.append(text); return }
    const tree = parser.parse(text)
    const raw = (part: SyntaxNode) => text.slice(part.from, part.to)
    for (let part = tree.topNode.firstChild; part; part = part.nextSibling) {
      if (part.name === "LinkReference") {
        const label = part.getChild("LinkLabel"), url = part.getChild("URL")
        if (label && url) urls.set(raw(label).slice(1, -1).trim().toLowerCase(), raw(url))
      } else if (part.name === "NoteDefinition") {
        const match = /^\[\^([^\]]+)\]:\s*([\s\S]*)/.exec(raw(part))
        if (match) definitions.set(match[1].toLowerCase(), match[2].replace(/\n(?:\t| {4})/g, "\n"))
      }
    }

    function add(target: HTMLElement, part: SyntaxNode, level: number) {
      const { name } = part
      if (name === "ListMark" || name === "QuoteMark" || name === "NoteDefinition" ||
          name === "LinkReference" || name === "BlockComment") return
      const value = raw(part)
      if (level > 32) { target.append(value); return }
      if (name === "BulletList" || name === "OrderedList" || name === "ListItem") {
        const list = doc.createElement(name === "ListItem" ? "li" : name === "BulletList" ? "ul" : "ol")
        if (name === "OrderedList") {
          const start = /^\s*(\d+)/.exec(value)?.[1]
          if (start && start !== "1") list.setAttribute("start", start)
        }
        for (let child = part.firstChild; child; child = child.nextSibling) add(list, child, level + 1)
        target.append(list)
      } else if (name === "Paragraph" || name === "Task") {
        const p = target.localName === "li" ? target : doc.createElement("p")
        const task = p === target && /^\[([^\]\n])\][ \t]+/.exec(value)
        if (task) {
          const input = doc.createElement("input")
          input.type = "checkbox"
          input.defaultChecked = task[1] !== " "
          p.dataset.task = task[1]
          p.append(input)
        }
        const body = task ? value.slice(task[0].length) : value
        inline(p, p === target ? body.replace(/\n[ \t]+/g, "\n") : body)
        if (p !== target) target.append(p)
      } else if (/^(ATX|Setext)Heading[1-6]$/.test(name)) {
        const heading = doc.createElement("h" + name.at(-1))
        const title = name.startsWith("ATX") ? value.replace(/^#{1,6}\s*/, "").replace(/[ \t]+#+[ \t]*$/, "")
          : value.slice(0, value.lastIndexOf("\n"))
        inline(heading, title.trim())
        heading.dataset.heading = heading.textContent ?? ""
        target.append(heading)
      } else if (name === "HorizontalRule") {
        target.append(doc.createElement("hr"))
      } else if (name === "Blockquote") {
        const quoted = value.replace(/^[ \t]*> ?/gm, "")
        const title = /^\[!([^\]|\n]+)(?:\|([^\]\n]*))?\]([+-]?)[ \t]*([^\n]*)(?:\n|$)/.exec(quoted)
        if (title) {
          const box = doc.createElement("div"), label = doc.createElement("div"), body = doc.createElement("div")
          const type = title[1].toLowerCase()
          box.dataset.callout = type
          box.dataset.calloutMetadata = title[2] ?? ""
          box.dataset.calloutFold = title[3]
          label.className = "callout-title"
          body.className = "callout-content"
          inline(label, title[4] || type[0].toUpperCase() + type.slice(1).replace(/-/g, " "))
          blocks(body, quoted.slice(title[0].length), level + 1)
          box.append(label, body)
          target.append(box)
        } else {
          const quote = doc.createElement("blockquote")
          blocks(quote, quoted, level + 1)
          target.append(quote)
        }
      } else if (name === "CodeBlock" || name === "FencedCode") {
        const pre = doc.createElement("pre"), code = doc.createElement("code")
        const info = part.getChild("CodeInfo")
        if (info) {
          const lang = raw(info).trim().split(/\s+/, 1)[0]
          if (/^[\w+.-]+$/.test(lang)) code.className = "language-" + lang
        }
        const body = part.getChildren("CodeText").map(raw).join("")
        code.textContent = body ? body + "\n" : ""
        pre.append(code)
        target.append(pre)
      } else if (name === "HTMLBlock") {
        const fragment = html?.block(view, value)
        if (fragment) {
          portableText(fragment, true)
          target.append(fragment)
        } else target.append(value)
      } else {
        for (const render of state.facet(copyBlock)) {
          const result = render(name, value, doc)
          if (result) { target.append(result); return }
        }
        target.append(value)
      }
    }
    for (let part = tree.topNode.firstChild; part; part = part.nextSibling) add(parent, part, depth)
  }

  blocks(root, input.replace(/\r\n?/g, "\n"), 0)
  if (notes.length) {
    const section = doc.createElement("section"), list = doc.createElement("ol")
    notes.forEach((value, i) => {
      const item = doc.createElement("li")
      item.id = "fn-" + (i + 1)
      inline(item, value, false)
      list.append(item)
    })
    section.append(doc.createElement("hr"), list)
    root.append(section)
  }
  return markdownMarker + root.innerHTML
}

// Run after CM writes its filtered plain text, so cut, line-wise paste,
// multi-cursor distribution and any host output filters remain native.
const portable = ViewPlugin.define(view => {
  function copy(event: ClipboardEvent) {
    const data = event.clipboardData
    if (!event.defaultPrevented || !data || data.types.length !== 1 || data.types[0] !== "text/plain" ||
        (event.target as Element | null)?.closest?.(".cm-editor") !== view.dom) return
    const text = data.getData("text/plain")
    try {
      const html = asHTML(view, text)
      data.setData("text/markdown", text)
      data.setData("text/html", html)
    } catch { /* Preserve the native copy when a clipboard type is unavailable. */ }
  }
  view.dom.addEventListener("copy", copy)
  view.dom.addEventListener("cut", copy)
  return { destroy() {
    view.dom.removeEventListener("copy", copy)
    view.dom.removeEventListener("cut", copy)
  } }
})

/** Add Markdown and portable HTML to plain text copies and cuts, including inline editors. */
export function richCopy() {
  return [portable, inlineEditor.of(() => portable)]
}
