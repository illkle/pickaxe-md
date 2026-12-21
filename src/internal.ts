import { linkCompletion } from "./link-completion.js"
import { linkPreview, type PreviewContent } from "./link-preview.js"
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { owner } from "./inline-editor.js"
import { previewMode } from "./index.js"
import type { CoreFeature } from "./core.js"
import { conceal, dragTargets, linkGestures, linkOpeners, linkText, referenceType, revealLink, touchesInline } from "./markers.js"

export interface Reference {
  path: string
  headings: string[]
  block?: string
}

export function parseReference(target: string): Reference {
  const [path, ...parts] = target.split("#")
  const block = parts.at(-1)?.startsWith("^") ? parts.pop()!.slice(1) : undefined
  return { path, headings: parts, block }
}

export function findReference(state: EditorState, ref: Reference) {
  if (!ref.block && !ref.headings.length) return 0
  const tree = syntaxTree(state)
  const pos = locate(state, ref, tree)
  if (pos != null || tree.length >= state.doc.length) return pos
  // Only an explicit lookup that missed the parsed prefix needs more
  // input. Never send an as-yet-unparsed local target to the host.
  const complete = ensureSyntaxTree(state, state.doc.length, Infinity)
  return complete ? locate(state, ref, complete) : undefined
}

function locate(state: EditorState, ref: Reference, tree: ReturnType<typeof syntaxTree>) {
  const stack: { name: string, level: number }[] = []
  let found: number | undefined
  tree.iterate({ enter(n) {
    if (found != null || ["FencedCode", "CodeBlock", "BlockComment"].includes(n.name)) return false
    const heading = /^(ATX|Setext)Heading(\d)$/.exec(n.name)
    if (heading) {
      const level = Number(heading[2])
      while (stack.length && stack.at(-1)!.level >= level) stack.pop()
      const name = state.doc.lineAt(n.from).text.replace(/^\s*#+\s+|\s+#+\s*$/g, "").trim()
      stack.push({ name, level })
    }
    const matches = ref.headings.every((part, i) =>
      part.toLowerCase() === stack[stack.length - ref.headings.length + i]?.name.toLowerCase())
    if (matches && (ref.block ? n.name === "BlockId" && state.sliceDoc(n.from + 1, n.to) === ref.block : heading)) found = n.from
  } })
  return found
}

export interface LinkSuggestion {
  target: string
  label?: string
  /** Text shown only in the completion menu. Does not add an alias. */
  displayLabel?: string
  detail?: string
}
export interface InternalOptions {
  open?: (ref: Reference, view: EditorView, event: MouseEvent) => void
  /** Supply Markdown for a dropped internal link. The fallback is the target as plain text. */
  dropText?: (ref: Reference, view: EditorView) => string | undefined
  suggest?: (query: string, signal: AbortSignal) => readonly LinkSuggestion[] | Promise<readonly LinkSuggestion[]>
  /** Return ordered tag names, without the leading #. */
  suggestTags?: (query: string, signal: AbortSignal) => readonly string[] | Promise<readonly string[]>
  format?: "wiki" | "markdown"
  /** Expand 【【, 】】 and ！【【 at the caret after the input method commits. */
  expandBrackets?: boolean
  /** Return plain text or a trusted element built by the host. */
  preview?: (ref: Reference, signal: AbortSignal) => PreviewContent | undefined | Promise<PreviewContent | undefined>
  /** Require Cmd on macOS and Ctrl on other platforms. Defaults to true. */
  previewRequiresModifier?: boolean
}

function destination(node: SyntaxNode, state: EditorState) {
  if (node.name === "WikiLink") {
    const raw = state.sliceDoc(node.from + 2, node.to - 2)
    const target = raw.split("|", 1)[0]
    let start = 0
    if (target.length < raw.length) {
      start = target.length
      while (raw[start] === "|") start++
    }
    if (raw[start] === "#" && start + 1 < raw.length && raw[start + 1] !== "|") start++
    return { target, from: node.from + 2 + start, to: node.to - 2 }
  }
  // CommonMark accepts line breaks in labels and titles. A live
  // inline replacement must never remove a physical line break.
  if (node.name !== "Link" || state.doc.lineAt(node.from).to < node.to) return
  const url = node.getChild("URL"), [open, close] = node.getChildren("LinkMark")
  if (!url || !close || close.from <= open.to) return
  let target = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "")
  if (/^(?:[\w+.-]+:|\/\/)/.test(target)) return
  try { target = decodeURIComponent(target) } catch { return }
  return { target, from: open.to, to: close.from }
}

// The browser still owns preedit text during a composition. Replacing it
// before compositionend can duplicate the candidate when it is committed.
const expandBrackets = ViewPlugin.define(view => {
  const win = view.dom.ownerDocument.defaultView!
  let timer: number | undefined
  let pending = false
  function schedule() {
    const { state } = view
    const { main, ranges } = state.selection
    if (state.readOnly || ranges.length !== 1 || !main.empty || main.head < 2) return
    const tail = state.doc.sliceString(Math.max(0, main.head - 3), main.head)
    const insert = tail.endsWith("！【【") ? "![[" : tail.endsWith("【【") ? "[[" : tail.endsWith("】】") ? "]]" : ""
    if (!insert) return
    pending = true
    timer = win.setTimeout(() => {
      if (view.composing || !view.hasFocus || view.state.readOnly || view.state.doc !== state.doc ||
          !view.state.selection.eq(state.selection)) return
      pending = false
      view.dispatch({ changes: { from: main.head - insert.length, to: main.head, insert },
        selection: { anchor: main.head }, userEvent: "input.type" })
    }, 10)
  }
  return {
    update(update) {
      if (!update.docChanged && !update.selectionSet) return
      win.clearTimeout(timer)
      pending = false
      if (update.transactions.some(tr => tr.isUserEvent("input.type") || tr.isUserEvent("input.paste"))) schedule()
    },
    finish() {
      if (!pending) return
      win.clearTimeout(timer)
      schedule()
    },
    destroy() { win.clearTimeout(timer) },
  }
}, { eventObservers: { compositionend() { this.finish() } } })

export function internalLinks(options: InternalOptions = {}): CoreFeature {
  function opener(view: EditorView, target: string) {
    if (!target) return
    const link = parseReference(target)
    if (link.path && !options.open) return
    return (event: MouseEvent) => {
      const parent = owner(view)
      const pos = !link.path ? findReference(parent.state, link) : undefined
      if (pos != null) {
        parent.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
        if (parent !== view) parent.focus()
      } else options.open?.(link, parent, event)
    }
  }
  return {
    inline: true, source: true,
    syntax: {
      defineNodes: ["WikiLink", "BlockId"],
      parseInline: [{
        name: "WikiLink", before: "Link",
        parse(cx, ch, pos) {
          if (ch === 94 && (pos === cx.offset || /\s/.test(cx.slice(pos-1, pos)))) {
            const id = /^\^[a-zA-Z0-9-]+(?=[ \t]*(?:\n|$))/.exec(cx.text.slice(pos - cx.offset))
            if (id) return cx.addElement(cx.elt("BlockId", pos, pos + id[0].length))
          }
          if (ch !== 91 || cx.char(pos + 1) !== 91 || cx.char(pos - 1) === 33) return -1
          const match = /^\[\[[^\[\]\n]*\]\]/.exec(cx.text.slice(pos - cx.offset))
          return match ? cx.addElement(cx.elt("WikiLink", pos, pos + match[0].length)) : -1
        },
      }],
    },
    reveal: "never",
    theme: [linkText, options.open || options.dropText ? dragTargets.of("internal") : [], options.expandBrackets === false ? [] : expandBrackets,
      EditorView.baseTheme({
        ".cm-lp-internal": { color: "var(--cm-lp-accent,#9870ea)", textDecoration: "underline", cursor: "pointer" },
        ".cm-lp-internal[data-lp-editing]": { cursor: "text", textDecoration: "none" },
        ".cm-lp-id": { fontSize: ".8em", verticalAlign: "text-top", color: "var(--cm-lp-muted,#888)" },
      }),
      EditorView.domEventHandlers({
        drop(event, view) {
          const raw = event.dataTransfer?.getData(referenceType)
          if (!raw || event.defaultPrevented) return false
          if (view.state.readOnly || view.composing) return true
          const at = view.posAtCoords(event, false)
          if (at == null) return false
          const text = view.state.toText(options.dropText?.(parseReference(raw), owner(view)) ?? raw)
          view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length },
            userEvent: "input.drop", scrollIntoView: true })
          view.focus()
          return true
        },
      }),
      linkOpeners.of((view, kind, value) => kind === "internal" ? opener(view, value) : undefined),
      linkGestures((view, event, force) => {
        const element = (event.target as Element).closest<HTMLElement>("[data-lp-target]")
        if (!force && (!element || element.hasAttribute("data-lp-editing"))) return
        let target = element?.dataset.lpTarget
        if (!target && force) {
          const pos = view.posAtCoords(event)
          if (pos == null) return
          for (let n: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, -1); n; n = n.parent) {
            target = destination(n, view.state)?.target
            if (target) break
          }
        }
        const open = target && opener(view, target)
        if (open) return { activate: () => open(event) }
      }),
      options.suggest || options.suggestTags ? linkCompletion(options) : [],
      options.preview ? linkPreview((_view, element) => {
        const path = element.dataset.lpTarget ?? element.dataset.lpPreview
        if (!path) return
        return { requireModifier: options.previewRequiresModifier !== false,
          load: signal => options.preview!(parseReference(path), signal) }
      }) : [],
    ],
    decorate(ref, state, ranges) {
      const source = previewMode(state) === "source"
      if (ref.name === "BlockId") ranges.push(Decoration.mark({ class: "cm-lp-id" }).range(ref.from, ref.to))
      if (ref.name !== "WikiLink" && ref.name !== "Link") return
      if (ref.name === "WikiLink" && ref.to === ref.from + 4) {
        ranges.push(Decoration.mark({ class: "cm-lp-mark" }).range(ref.from, ref.to))
        return
      }
      const link = destination(ref.node, state)
      if (!link) return
      const active = source || touchesInline(ref, state)
      if (active && link.target && options.preview) {
        const from = ref.name === "WikiLink" ? ref.from + 2 : link.from
        if (from < link.to) ranges.push(Decoration.mark({ attributes: { "data-lp-preview": link.target } }).range(from, link.to))
      }
      if (source) return
      if (active) revealLink(ref, ranges)
      else {
        conceal(ranges, ref.from, link.from, link.to, ref.to)
        if (ref.name === "WikiLink") {
          for (const pipe of state.sliceDoc(link.from, link.to).matchAll(/\|(?:#(?=[^|]))?/g)) {
            const pos = link.from + pipe.index
            ranges.push(Decoration.replace({}).range(pos, pos + pipe[0].length))
          }
        }
      }
      if (link.from >= link.to) return
      const attributes: Record<string, string> = {}
      if (link.target) attributes["data-lp-target"] = link.target
      if (active) attributes["data-lp-editing"] = ""
      else if (link.target && (options.open || options.dropText || link.target.startsWith("#"))) {
        attributes.draggable = "true"
        attributes.tabindex = "-1"
      }
      ranges.push(Decoration.mark({ class: "cm-lp-internal", attributes }).range(link.from, link.to))
    },
  }
}
