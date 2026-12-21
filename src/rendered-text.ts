import { parser } from "@lezer/markdown"
import type { SyntaxNode } from "@lezer/common"
import { renderedInline } from "./rendered-inline.js"
import { inlineNoteEnd } from "./inline-note.js"
import type { InlineHTML } from "./inline-editor.js"
import { externalDestination } from "./markers.js"
import { coreSyntax } from "./syntax.js"
import { readingSyntax } from "./reading-syntax.js"
import { highlightColor } from "./colors.js"

// A rendered fragment uses matched Markdown pairs. The editing grammar
// becomes active when the cursor returns to the source.
export const inlineParser = parser.configure(coreSyntax).configure([renderedInline, {
  defineNodes: ["CellLink", "CellFootnote", "CellInlineNote", "CellId"],
  parseInline: [{
    name: "TableInline", before: "Link",
    parse(cx, ch, pos) {
      if (ch === 94) {
        if (cx.char(pos + 1) === 91) {
          const end = inlineNoteEnd(cx, pos)
          if (end != null) return cx.addElement(cx.elt("CellInlineNote", pos, end + 1))
        }
        if ((pos === cx.offset || /\s/.test(cx.slice(pos - 1, pos))) && /^\^[\w-]+$/.test(cx.slice(pos, cx.end)))
          return cx.addElement(cx.elt("CellId", pos, cx.end))
      }
      if (ch !== 33 && ch !== 91) return -1
      if (ch === 91 && cx.char(pos + 1) === 94) {
        const note = /^\[\^[^\]\s]+\]/.exec(cx.text.slice(pos - cx.offset))
        if (note) return cx.addElement(cx.elt("CellFootnote", pos, pos + note[0].length))
      }
      const match = /^!?\[\[[^\]\n]+\]\]/.exec(cx.text.slice(pos - cx.offset))
      if (!match) return -1
      return cx.addElement(cx.elt("CellLink", pos, pos + match[0].length))
    },
  }],
}])
// Block boundaries in a callout have already been resolved. A remaining
// line of equals signs in multi-line prose is literal, not a second title.
let proseParser: typeof inlineParser | undefined
const tags: Record<string, string> = { StrongEmphasis: "b", Emphasis: "i", InlineCode: "code",
  Strikethrough: "s", Link: "u", Image: "u", CellLink: "u", Highlight: "mark", Hashtag: "span", Autolink: "u" }

// Store the start of each actionable label in the decoded cell. The
// text can contain entities, hidden comments or generated separators, so
// offsets taken from the rendered text need not match a Markdown offset.
export const labelStart = new WeakMap<Element, number>()
export const imageEnds = new WeakMap<Node, { from: number, to: number }>()

interface RenderOptions {
  mode?: "callout" | "cell"
  breaks?: readonly number[]
  renderImage?: (node: SyntaxNode, raw: string) => HTMLElement | undefined
  draggable: readonly ("internal" | "external")[]
}

// Render a source fragment independently of any editing widgets. A cell
// supplies the mapping for soft breaks and a host-owned image resolver.
// A clipboard fragment has neither and never initiates resource loads.
export interface TextReferences {
  urls: ReadonlyMap<string, string>
  note: (label: string, inline: boolean, at: number) => number | HTMLElement | undefined
}

export function renderText(content: HTMLElement, raw: string, html?: InlineHTML, options?: RenderOptions, refs?: TextReferences) {
  const { breaks = [], renderImage, draggable = [] } = options ?? {}
  const callout = options?.mode === "callout"
  const cell = options && !callout
  // A prefix keeps a fragment starting with "#" or "-" in an inline parsing context.
  const text = "x " + raw
  const doc = content.ownerDocument
  const grammar = callout && raw.includes("\n")
    ? proseParser ??= inlineParser.configure(readingSyntax)
    : inlineParser
  const tree = grammar.parse(text)
  const approved = html && text.includes("<") ? html.tags(tree, text, callout) : undefined
  // Anchors are visited in document order, including across hidden spans.
  let next = 0
  function offset(position: number) {
    while (next < breaks.length && breaks[next] + 4 <= position - 2) next++
    return position - 2 - next * 3
  }
  function literal(el: HTMLElement, from: number, to: number, replacement?: string) {
    if (from >= to) return
    const value = replacement ?? text.slice(from, to)
    if (cell || !value.includes("\n")) return el.append(value)
    const lines = value.split("\n")
    el.append(lines[0])
    for (const line of lines.slice(1)) el.append(doc.createElement("br"), callout ? line : "\n" + line)
  }
  function separated(el: HTMLElement, from: number, to: number, delimiter: string, separator: string) {
    let at = from
    for (let i = from; i < to; i++) if (text[i] === delimiter) {
      literal(el, at, i)
      literal(el, i, i + 1, separator)
      at = i + 1
    }
    literal(el, at, to)
  }
  function reference(node: SyntaxNode) {
    if (!refs?.urls.size || node.name !== "Link") return
    const label = node.getChild("LinkLabel")
    const key = label && label.to > label.from + 2 ? text.slice(label.from + 1, label.to - 1)
      : text.slice(node.from + 1, node.getChildren("LinkMark")[1]?.from ?? node.to)
    return refs.urls.get(key.trim().toLowerCase())
  }
  const bare = (node: SyntaxNode) => node.name === "Link" && !node.getChild("URL") &&
    text.slice(node.to - 3, node.to) !== "]()" && !reference(node)
  function append(el: HTMLElement, node: SyntaxNode) {
    if (node.name === "Link" || node.name === "Autolink" || node.name === "URL") {
      const url = node.name === "URL" ? node : node.getChild("URL")
      const raw = url ? text.slice(url.from, url.to) : reference(node)
      if (raw) {
        const external = externalDestination(raw, node.name === "Link" ? "link" : "auto")
        if (external) {
          el.dataset.lpUrl = external
          el.className = "cm-lp-link"
          el.title = external
        } else if (node.name === "Link" && !/^(?:[\w+.-]+:|\/\/)/.test(raw)) {
          try { el.dataset.lpTarget = decodeURIComponent(raw.replace(/^<|>$/g, "")) } catch { /* malformed URL */ }
          el.className = "cm-lp-internal"
        }
      }
      if (node.name !== "Link" && url) return literal(el, url.from, url.to)
    }
    if (node.name === "CellLink") {
      const start = node.from + (text[node.from] === "!" ? 3 : 2)
      const [path, label] = text.slice(start, node.to - 2).split("|")
      if (text[node.from] !== "!") {
        if (path) el.dataset.lpTarget = path
        el.className = "cm-lp-internal"
      }
      if (label != null && text[node.from] !== "!") separated(el, start + path.length + 1, node.to - 2, "|", "\\|")
      else if (label && !/^\d+(x\d+)?$/.test(label)) literal(el, start + path.length + 1, node.to - 2)
      else separated(el, start + Number(path.startsWith("#")), start + path.length, "#", " > ")
      return
    }
    if (node.name === "InlineCode") {
      let start = node.firstChild!.to, end = node.lastChild!.from
      // Strip one padding space on either side, leaving all-space code intact.
      if (text[start] === " " && text[end - 1] === " " && /[^ ]/.test(text.slice(start, end))) {
        start++
        end--
      }
      if (cell) separated(el, start, end, "|", "\\|")
      else el.append(text.slice(start, end).replace(/\n/g, " "))
      return
    }
    let pos = Math.max(2, node.from)
    if (node.name === "Highlight") {
      const color = highlightColor(text.slice(node.from + 2, node.from + 4))
      if (!options) el.dataset.highlight = color.symbol ? color.label.toLowerCase() : ""
      el.style.backgroundColor = color.background
      el.style.color = callout ? "var(--cm-lp-text,inherit)" : "inherit"
      if (color.symbol) pos += 4
    }
    if (node.name === "Hashtag") {
      el.className = "cm-lp-tag"
      el.dataset.lpTag = text.slice(node.from + 1, node.to)
    }
    const brackets = bare(node)
    for (let child = node.firstChild; child; child = child.nextSibling) {
      literal(el, pos, child.from)
      if (!brackets && (node.name === "Link" || node.name === "Image") && child.name === "LinkMark" &&
        text[child.from] === "]") return
      const standalone = child.name === "URL" && !["Link", "Image", "Autolink"].includes(node.name)
      const tag = standalone && externalDestination(text.slice(child.from, child.to), "auto") ?
        "u" : bare(child) ? null : tags[child.name]
      const paired = approved?.get(child.from)
      if (paired && child.name === "HTMLTag") {
        if (paired[0] === "/") {
          if (paired.length > 1 && el !== content) {
            if (paired === "/details") el.classList.add("cm-lp-html-closed")
            if (callout && child.to < node.to && /^\/(?:p|ul|ol|pre|blockquote|h[1-6])$/.test(paired))
              el.classList.add("cm-lp-html-followed")
            el = el.parentElement ?? content
          }
        } else {
          const element = doc.createElement(paired)
          if (paired === "code") element.className = "cm-lp-code"
          if (options) html?.decorate(element, text.slice(child.from, child.to))
          el.append(element)
          if (paired !== "hr" && paired !== "wbr" && paired !== "br") el = element
        }
      } else if (child.name === "HTMLTag" && /^<br(?=[\s/>])/i.test(text.slice(child.from, child.to))) {
        el.append(doc.createElement("br"))
      } else if (!cell && child.name === "HardBreak") {
        el.append(doc.createElement("br"), callout ? "" : "\n")
      } else if (standalone && !tag) {
        literal(el, child.from, child.to)
      } else if (child.name === "CellFootnote" || child.name === "CellInlineNote") {
        const number = refs?.note(text.slice(child.from + 2, child.to - 1), child.name === "CellInlineNote", child.from - 2)
        if (typeof number === "object") el.append(number)
        else if (number) {
          const note = doc.createElement("sup")
          const link = doc.createElement("a")
          link.dataset.lpTarget = "#fn-" + number
          link.textContent = "[" + number + "]"
          note.append(link)
          el.append(note)
        } else if (child.name === "CellFootnote") literal(el, child.from + 2, child.to - 1)
        else if (callout) literal(el, child.from, child.to)
        else {
          const note = doc.createElement("sup")
          const link = doc.createElement("a")
          link.className = "cm-lp-cell-note"
          note.append(link)
          el.append(note)
        }
      } else if (child.name === "InlineComment" || child.name === "CellId") {
        if (child.name === "InlineComment" && text.indexOf("%%", child.from + 2) < 0)
          literal(el, child.from, child.to)
      } else if (child.name === "Entity") {
        const entity = text.slice(child.from, child.to)
        if (/^&(?:[a-z][a-z0-9]{1,32}|#\d{1,8}|#x[\da-f]{1,6});$/i.test(entity)) {
          // Decode only the single entity token. No element or attribute
          // can be introduced into the host DOM by its value.
          const decoder = doc.createElement("textarea")
          decoder.innerHTML = entity
          literal(el, child.from, child.to, decoder.value)
        } else literal(el, child.from, child.to)
      } else if (child.name === "OpenMark" || child.name === "LinkMark" && brackets) {
        literal(el, child.from, child.to)
      } else if (tag) {
        if (renderImage && (child.name === "Image" || child.name === "CellLink" && text[child.from] === "!")) {
          const image = renderImage(child, text.slice(child.from, child.to))
          if (image) {
            imageEnds.set(image, { from: offset(child.from), to: offset(child.to) })
            el.append(image)
            pos = child.to
            continue
          }
        }
        const part = doc.createElement(!cell && (child.name === "Image" ||
          child.name === "CellLink" && text[child.from] === "!") ? "span" : tag)
        if (cell && (tag === "u" || child.name === "Hashtag")) labelStart.set(part, offset(child.from))
        if (child.name === "InlineCode") part.className = "cm-lp-code"
        if (callout && tag === "b") part.className = "cm-lp-strong"
        append(part, child)
        if (part.dataset.lpUrl && draggable.includes("external")) {
          part.draggable = true
          part.dataset.lpDragLabel = ""
        }
        if (part.dataset.lpTarget && (draggable.includes("internal") || part.dataset.lpTarget.startsWith("#")))
          part.draggable = true
        el.append(part)
      } else if (child.name === "Escape") literal(el, child.from + 1, child.to)
      else if (!/Mark$|^(URL|LinkTitle)$/.test(child.name)) append(el, child)
      pos = Math.max(pos, child.to)
    }
    literal(el, pos, node.to)
  }
  append(content, tree.topNode)
}

// Inline notes count across the cells of one rendered table. Assign the
// labels after painting so focusing and releasing a cell keeps its number.
export function numberCellNotes(root: ParentNode, start = 0) {
  for (const note of Array.from(root.querySelectorAll(".cm-lp-cell-note"))) {
    const label = "[" + ++start + "]"
    if (note.textContent !== label) note.textContent = label
  }
  return start
}

// Convert only the detached nodes we rendered. Leave user-supplied tag
// attributes, editor classes, styles, handlers and resource URLs behind.
export function portableText(root: ParentNode, semantic = false) {
  for (const elem of Array.from(root.querySelectorAll("*"))) {
    const external = elem.getAttribute("data-lp-url")
    const path = elem.getAttribute("data-lp-target")?.trim()
    const tag = semantic && elem.getAttribute("data-lp-tag")
    const highlight = semantic && elem.localName === "mark" ? elem.getAttribute("data-highlight") : null
    const open = elem.localName === "details" && elem.hasAttribute("open")
    for (const attribute of Array.from(elem.attributes)) elem.removeAttribute(attribute.name)
    if (open) elem.setAttribute("open", "")
    if (highlight != null) elem.setAttribute("data-highlight", highlight)
    // Web and mail destinations came from the link parser. Wiki targets
    // are arbitrary strings and must be relative to become clickable.
    const href = external ?? (tag ? "#" + tag : path && !/^(?:[\w+.-]+:|[/\\])|[\x00-\x1f]/.test(path) ? path : null)
    if (href && (elem.localName === "u" || elem.localName === "a" || tag)) {
      const link = elem.ownerDocument.createElement("a")
      link.setAttribute("href", href)
      link.append(...Array.from(elem.childNodes))
      elem.replaceWith(link)
    } else if (semantic && /^(b|i|s)$/.test(elem.localName)) {
      const mark = elem.ownerDocument.createElement(elem.localName === "b" ? "strong" : elem.localName === "s" ? "del" : "em")
      mark.append(...Array.from(elem.childNodes))
      elem.replaceWith(mark)
    }
  }
}
