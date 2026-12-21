import { autocompletion, selectedCompletion, startCompletion, type Completion, type CompletionSource } from "@codemirror/autocomplete"
import { syntaxTree } from "@codemirror/language"
import { EditorState, Prec } from "@codemirror/state"
import { Decoration, EditorView, hoverTooltip, keymap } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { inlineKeys, owner } from "./inline-editor.js"
import { previewMode } from "./index.js"
import type { CoreFeature } from "./core.js"
import { conceal, linkGestures, linkOpeners, linkText, referenceType, revealLink, touchesInline } from "./markers.js"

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
  const stack: { name: string, level: number }[] = []
  let found: number | undefined
  if (!ref.block && !ref.headings.length) return 0
  syntaxTree(state).iterate({ enter(n) {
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
  format?: "wiki" | "markdown"
  preview?: (ref: Reference, signal: AbortSignal) => string | undefined | Promise<string | undefined>
}

const wikiTarget = Symbol("wikiTarget")
type WikiChoice = Completion & { [wikiTarget]: string }

function endOfLink(state: EditorState, to: number) {
  return to + (/^\]{1,2}/.exec(state.sliceDoc(to, to + 2))?.[0].length ?? 0)
}

// Tab completes the path while keeping the caret ready for #, ^ or |.
// Do not intercept list keys or completions from other language sources.
function completeLink(view: EditorView, keepOpen: boolean) {
  const { state } = view
  const choice = selectedCompletion(state) as WikiChoice | null
  const cursor = state.selection.main
  if (!choice?.[wikiTarget] || !cursor.empty || state.readOnly || view.composing) return false
  const prefix = /\[\[[^\[\]\n|]*$/.exec(state.sliceDoc(state.doc.lineAt(cursor.head).from, cursor.head))
  if (!prefix) return false
  const from = cursor.head - prefix[0].length
  if (!keepOpen && typeof choice.apply === "function") {
    choice.apply(view, choice, from, cursor.head)
  } else {
    const insert = "[[" + choice[wikiTarget] + "]]"
    view.dispatch({ changes: { from, to: endOfLink(state, cursor.head), insert },
      selection: { anchor: from + insert.length - 2 }, userEvent: "input.complete" })
    startCompletion(view)
  }
  return true
}

function completion(suggest: NonNullable<InternalOptions["suggest"]>, format: InternalOptions["format"]): CompletionSource {
  return async cx => {
    // A mirrored edit in an unfocused parent must not open a second menu.
    if (cx.view && !cx.view.hasFocus) return null
    const prefix = cx.matchBefore(/\[\[[^\[\]\n|]*/)
    if (!prefix) return null
    for (let n: SyntaxNode | null = syntaxTree(cx.state).resolve(prefix.from, 1); n; n = n.parent)
      if (["InlineCode","OpenCode","CodeBlock","FencedCode","HTMLBlock","InlineComment","BlockComment"].includes(n.name)) return null
    const controller = new AbortController()
    cx.addEventListener("abort", () => controller.abort(), { onDocChange: true })
    try {
      const choices = await suggest(prefix.text.slice(2), controller.signal)
      if (cx.aborted) return null
      return { from: prefix.from, filter: false, options: choices.map(({ target, label, displayLabel, detail }): WikiChoice => ({
        [wikiTarget]: target,
        label: displayLabel || label || target, detail, apply(view: EditorView, _item, from, to) {
          if (view.state.readOnly) return
          const end = endOfLink(view.state, to)
          const insert = format === "markdown"
            ? "[" + (label || target).replace(/\]/g, "\\]") + "](" + target.replace(/ /g, "%20").replace(/\)/g, "%29") + ")"
            : "[[" + target + (label && label !== target ? "|" + label : "") + "]]"
          view.dispatch({ changes: { from, to: end, insert }, selection: { anchor: from + insert.length }, userEvent: "input.complete" })
        },
      })) }
    } catch { return null }
  }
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
  if (node.name !== "Link") return
  const url = node.getChild("URL"), [open, close] = node.getChildren("LinkMark")
  if (!url || !close || close.from <= open.to) return
  let target = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "")
  if (/^(?:[\w+.-]+:|\/\/)/.test(target)) return
  try { target = decodeURIComponent(target) } catch { return }
  return { target, from: open.to, to: close.from }
}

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
  const source = options.suggest && completion(options.suggest, options.format)
  return {
    inline: true,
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
          const match = /^\[\[[^\[\]\n]+\]\]/.exec(cx.text.slice(pos - cx.offset))
          return match ? cx.addElement(cx.elt("WikiLink", pos, pos + match[0].length)) : -1
        },
      }],
    },
    reveal: "never",
    theme: [linkText,
      EditorView.baseTheme({
        ".cm-tooltip-autocomplete:has(.cm-lp-choice)": {
          background: "light-dark(#fff, #252525)", color: "inherit", padding: "5px",
          border: "1px solid var(--cm-lp-border,#8885)", borderRadius: "8px", boxShadow: "0 4px 16px #0002",
          maxWidth: "min(30rem, 92vw)", font: "14px system-ui, sans-serif",
        },
        ".cm-tooltip-autocomplete:has(.cm-lp-choice)::after": {
          content: "'# to link heading    ^ to link blocks    | to change display text'",
          display: "block", fontSize: "11px", whiteSpace: "pre-wrap", opacity: ".75", padding: "6px 6px 2px",
        },
        ".cm-tooltip-autocomplete ul:has(.cm-lp-choice)": { font: "inherit" },
        ".cm-tooltip-autocomplete ul li.cm-lp-choice": { padding: "5px 8px", borderRadius: "5px", textOverflow: "ellipsis", overflow: "hidden" },
        '.cm-tooltip-autocomplete ul li.cm-lp-choice[aria-selected="true"]': {
          background: "var(--cm-lp-selection,#8a5cf533)", color: "inherit",
        },
        ".cm-lp-choice .cm-completionIcon": { display: "none" },
        ".cm-lp-choice .cm-completionDetail": { float: "right", opacity: ".7", fontStyle: "normal" },
        ".cm-lp-internal": { color: "var(--cm-lp-accent,#9870ea)", textDecoration: "underline", cursor: "pointer" },
        ".cm-lp-internal[data-lp-editing]": { cursor: "text", textDecoration: "none" },
        ".cm-lp-id": { fontSize: ".8em", verticalAlign: "text-top", color: "var(--cm-lp-muted,#888)" },
        ".cm-lp-preview": { maxWidth: "28em", padding: "1em", whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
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
      source ? [
        inlineKeys.of((view, key) => /^(?:Tab|Enter|ArrowUp|ArrowDown|Escape)$/.test(key) && !!selectedCompletion(view.state)),
        EditorState.languageData.of(() => [{ autocomplete: source }]), autocompletion({
          optionClass: choice => wikiTarget in choice ? "cm-lp-choice" : "",
        }),
        Prec.highest(keymap.of([
          { key: "Tab", run: view => completeLink(view, true) },
          { key: "Enter", run: view => completeLink(view, false) },
        ]))] : [],
      options.preview ? hoverTooltip((view, pos) => {
        if (previewMode(view.state) !== "live") return null
        let n: SyntaxNode | null = syntaxTree(view.state).resolve(pos, 1)
        while (n && !["WikiLink", "Link"].includes(n.name)) n = n.parent
        if (!n) return null
        const link = destination(n, view.state)
        if (!link) return null
        return { pos: n.from, end: n.to, create() {
          const controller = new AbortController()
          const dom = view.dom.ownerDocument.createElement("div")
          dom.className = "cm-lp-preview"
          dom.textContent = link.target
          Promise.resolve().then(() => options.preview!(parseReference(link.target), controller.signal)).then(text => {
            if (text && !controller.signal.aborted) dom.textContent = text
          }).catch(() => {})
          return { dom, destroy: () => controller.abort() }
        } }
      }, { hideOnChange: true }) : [],
    ],
    decorate(ref, state, ranges) {
      if (ref.name === "BlockId") ranges.push(Decoration.mark({ class: "cm-lp-id" }).range(ref.from, ref.to))
      if (ref.name !== "WikiLink" && ref.name !== "Link") return
      const link = destination(ref.node, state)
      if (!link) return
      const active = touchesInline(ref, state)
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
