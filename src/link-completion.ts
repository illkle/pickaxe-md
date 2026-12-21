import {
  autocompletion, closeCompletion, completionStatus, currentCompletions, selectedCompletion,
  selectedCompletionIndex, setSelectedCompletion, startCompletion, type Completion, type CompletionSource,
} from "@codemirror/autocomplete"
import { syntaxTree } from "@codemirror/language"
import { EditorState, Prec } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import type { InternalOptions, LinkSuggestion } from "./internal.js"
import { inlineKeys } from "./inline-editor.js"

const wiki = Symbol("wiki")
interface WikiChoice extends Completion {
  [wiki]: { query: string, value: LinkSuggestion, format?: InternalOptions["format"], tag?: boolean }
}
const isWiki = (choice?: Completion | null): choice is WikiChoice => !!choice && wiki in choice
const fileQuery = (text: string) => !/[#^|]/.test(text)
const continuingTag = new WeakMap<EditorView, { choice: WikiChoice, head: number, doc: EditorState["doc"] }>()

function pendingTag(view: EditorView) {
  const last = continuingTag.get(view)
  const state = view.state
  if (last && last.doc === state.doc && last.head === state.selection.main.head && completionStatus(state) === "pending")
    return last.choice
}

function context(state: EditorState) {
  const { head, empty } = state.selection.main
  if (!empty || state.readOnly || state.selection.ranges.length > 1) return
  const line = state.doc.lineAt(head)
  const before = line.text.slice(0, head - line.from)
  const start = before.lastIndexOf("[[")
  if (start < 0 || before.lastIndexOf("]") > start) return
  const query = before.slice(start + 2)
  if (/\.(?:png|jpe?g|gif|bmp|webp|svg|avif)\|/i.test(query)) return
  const from = line.from + start
  for (let n: SyntaxNode | null = syntaxTree(state).resolve(from, 1); n; n = n.parent)
    if (["InlineCode","OpenCode","CodeBlock","FencedCode","HTMLBlock","InlineComment","BlockComment"].includes(n.name)) return
  const tail = line.text.slice(head - line.from)
  const end = tail.indexOf("]]")
  const rest = end >= 0 && !tail.slice(0, end).includes("[[") ? tail.slice(0, end + 2) : tail.startsWith("]") ? "]" : ""
  const alias = /\|([^\]]*)\]\]$/.exec(rest)?.[1]
  return { from, to: head + rest.length, query, alias }
}

// Complete just the current link. Preserve an existing alias when replacing
// its target, and leave the caret before the alias for a chained lookup.
function apply(view: EditorView, choice: WikiChoice, action: "accept" | "literal" | "tab" | "#" | "^") {
  const pos = context(view.state)
  const { query, value, format } = choice[wiki]
  if (!pos || pos.query !== query || view.composing) return false
  const { from, to } = pos
  const literal = action === "literal"
  const chain = action === "#" || action === "^"
  const target = literal ? query : value.target
  const file = target.split("#", 1)[0]
  const basename = file.slice(file.lastIndexOf("/") + 1).replace(/\.md$/i, "")
  const alias = literal ? "" : value.label && value.label !== target ? value.label :
    pos.alias ?? (file.includes("/") && target === file && !/\.[^.]+$/.test(basename) ? basename : "")
  let insert: string, anchor: number, head: number
  let again = false
  if (format === "markdown" && !chain) {
    const fragment = target.includes("#") ? target.slice(target.lastIndexOf("#") + 1) : null
    const text = literal ? "" : value.label ?? (fragment != null ? fragment.startsWith("^") ? pos.alias ?? "" : fragment :
      basename.replace(/\.(?:png|jpe?g|gif|bmp|webp|svg|avif)$/i, ""))
    insert = "[" + text.replace(/\]/g, "\\]") + "](" + target.replace(/ /g, "%20").replace(/\)/g, "%29") + ")"
    anchor = head = from + (text ? insert.length : 1)
  } else {
    const path = target + (chain ? action : "")
    insert = "[[" + path + (alias ? "|" + alias : "") + "]]"
    anchor = head = from + insert.length
    if (chain) {
      anchor = head = from + 2 + path.length
      again = true
    } else if (action === "tab") {
      head -= 2
      anchor = head - alias.length
      again = !alias
    }
  }
  view.dispatch({ changes: { from, to, insert }, selection: { anchor, head }, userEvent: "input.complete", scrollIntoView: true })
  if (again) startCompletion(view)
  return true
}

function tagPrefix(state: EditorState) {
  const { head, empty } = state.selection.main
  if (!empty || state.readOnly || state.selection.ranges.length > 1) return
  const line = state.doc.lineAt(head)
  const match = /(?:^|\s)#([\p{L}\p{M}\p{N}\p{So}\p{Sk}\u200d_/-]*)$/u.exec(line.text.slice(0, head - line.from))
  if (!match || line.text[head - line.from] === "#") return
  const from = head - match[1].length
  for (let n: SyntaxNode | null = syntaxTree(state).resolve(from - 1, 1); n; n = n.parent)
    if (["InlineCode","OpenCode","CodeBlock","FencedCode","HTMLBlock","InlineComment","BlockComment","WikiLink"].includes(n.name)) return
  return { from, to: head, query: match[1] }
}

function chooseTag(view: EditorView, choice: WikiChoice, tab: boolean) {
  const pos = tagPrefix(view.state)
  if (!pos || view.composing) return false
  const name = choice.label
  // A second Tab may arrive during the refresh for the previous path
  // segment. The visible suggestion can still complete that exact prefix.
  if (pos.query !== choice[wiki].query && !name.startsWith(pos.query)) return true
  // Tab fills one level of a nested tag at a time. A search for a word
  // deep in the path includes any parent levels needed to reach it.
  let at = 0
  const lower = name.toLowerCase()
  for (const ch of pos.query.toLowerCase()) {
    const index = lower.indexOf(ch, at)
    if (index >= 0) at = index + ch.length
  }
  const slash = name.indexOf("/", at)
  const insert = tab ? slash < 0 ? name : name.slice(0, slash + 1) : name + " "
  view.dispatch({ changes: { from: pos.from, to: pos.to, insert },
    selection: { anchor: pos.from + insert.length }, userEvent: "input.type", scrollIntoView: true })
  if (tab) {
    startCompletion(view)
    continuingTag.set(view, { choice, head: view.state.selection.main.head, doc: view.state.doc })
  }
  return true
}

function completion({ suggest, suggestTags, format }: InternalOptions): CompletionSource {
  return async cx => {
    // A mirrored edit in an unfocused parent must not open a second menu.
    if (cx.view && !cx.view.hasFocus) return null
    const pos = suggest && context(cx.state)
    const tag = !pos && suggestTags && tagPrefix(cx.state)
    if (!pos && !tag) return null
    const controller = new AbortController()
    cx.addEventListener("abort", () => controller.abort(), { onDocChange: true })
    try {
      if (tag && suggestTags) {
        const { query, from } = tag
        const names = await suggestTags(query, controller.signal)
        if (cx.aborted || !names.length) return null
        return { from, filter: false, options: names.map((name): WikiChoice => ({
          [wiki]: { query, value: { target: name }, tag: true },
          label: name.replace(/^#/, ""),
          apply(view, choice) { if (isWiki(choice)) chooseTag(view, choice, false) },
        })) }
      }
      if (!pos || !suggest) return null
      const { query, from } = pos
      let choices = await suggest(query, controller.signal)
      if (cx.aborted) return null
      const bar = query.indexOf("|")
      if (bar >= 0) {
        const path = query.slice(0, bar), text = query.slice(bar + 1)
        const aliases = choices.filter(item => item.label && item.target.replace(/\.md(?=#|$)/, "") === path.replace(/\.md(?=#|$)/, ""))
        choices = aliases.length ? aliases : [{ target: path, label: text, displayLabel: text || "Display text", detail: path }]
      }
      if (!choices.length) choices = [{ target: query, label: "", displayLabel: "No match found" }]
      return { from: from + 2, filter: false, options: choices.map((value): WikiChoice => ({
        [wiki]: { query, value, format },
        label: value.displayLabel || value.label || value.target,
        detail: value.detail ?? (value.label ? value.target : undefined),
        apply(view, choice) { if (isWiki(choice)) apply(view, choice, "accept") },
      })) }
    } catch { return null }
  }
}

function handleKey(event: KeyboardEvent, view: EditorView) {
  if (event.isComposing || view.composing || event.metaKey || event.altKey || view.state.readOnly) return false
  const { state } = view
  const items = currentCompletions(state)
  const pending = pendingTag(view)
  const first = items[0] ?? pending, selected = selectedCompletion(state) ?? pending
  if (!isWiki(first) || selected && !isWiki(selected)) return false
  const { query, tag } = first[wiki]
  const key = event.ctrlKey ? "Ctrl-" + event.key : event.key
  if (key === "Escape") return closeCompletion(view)
  if (tag && key === "Enter" && event.shiftKey) return false
  if (tag && selected && (key === "Enter" || key === "Tab") && !event.shiftKey)
    return chooseTag(view, selected, key === "Tab")
  if (key === "Enter" && event.shiftKey) return apply(view, first, "literal")
  if (event.shiftKey && key === "Tab") return true
  if (key === "Tab" || key === "Enter") return !selected || apply(view, selected, key === "Tab" ? "tab" : "accept")
  if (key === "#" || key === "^") {
    if (tag || !selected || !fileQuery(query) && !(key === "#" && !/[|^]/.test(query))) return false
    return apply(view, selected, key)
  }
  if (event.shiftKey) return false
  const index = selectedCompletionIndex(state) ?? -1, last = items.length - 1
  let move: number
  switch (key) {
    case "ArrowUp": case "Ctrl-p": move = index <= 0 ? last : index - 1; break
    case "ArrowDown": case "Ctrl-n": move = index === last ? 0 : index + 1; break
    case "PageUp": move = Math.max(0, index - 1); break
    case "PageDown": move = Math.min(last, index + 1); break
    case "Home": move = 0; break
    case "End": move = last; break
    default: return false
  }
  view.dispatch({ effects: setSelectedCompletion(move) })
  return true
}

export function linkCompletion(options: InternalOptions) {
  const source = completion(options)
  return [
    suggestionTheme,
    inlineKeys.of((view, key) => /^(?:(?:Shift\+)?(?:Tab|Enter)|ArrowUp|ArrowDown|PageUp|PageDown|Home|End|Escape)$/.test(key) &&
      isWiki(currentCompletions(view.state)[0] ?? pendingTag(view))),
    EditorState.languageData.of(() => [{ autocomplete: source }]),
    autocompletion({
      activateOnTypingDelay: 50,
      optionClass: choice => {
        if (!isWiki(choice)) return ""
        const { tag, query, value } = choice[wiki]
        if (tag) return "cm-lp-choice cm-lp-tag-choice"
        return "cm-lp-choice" + (fileQuery(query) ? " cm-lp-file" : "") +
          (value.label ? " cm-lp-alias" : /^H[1-6]$/.test(value.detail ?? "") ? " cm-lp-heading-choice" : "")
      },
      addToOptions: [{ position: 90, render(choice, _, view) {
        if (!isWiki(choice)) return null
        const hit = view.dom.ownerDocument.createElement("span")
        hit.className = "cm-lp-choice-hit"
        hit.setAttribute("aria-hidden", "true")
        hit.onmousemove = () => {
          const index = currentCompletions(view.state).indexOf(choice)
          if (index >= 0 && index !== selectedCompletionIndex(view.state))
            view.dispatch({ effects: setSelectedCompletion(index) })
        }
        return hit
      } }],
    }),
    Prec.highest(EditorView.domEventHandlers({ keydown: handleKey })),
    EditorView.updateListener.of(({ view, state, startState, selectionSet, docChanged, transactions }) => {
      if (continuingTag.has(view) && !pendingTag(view)) continuingTag.delete(view)
      const first = currentCompletions(state)[0]
      const prev = currentCompletions(startState)[0]
      if (isWiki(first) && !first[wiki].tag && prev !== first && ["", "#", "^"].includes(first[wiki].query)) {
        // A bare prompt has no preselected document. Keep other completion
        // providers' selectOnOpen behavior intact.
        queueMicrotask(() => {
          if (currentCompletions(view.state)[0] === first && selectedCompletion(view.state))
            view.dispatch({ effects: setSelectedCompletion(-1) })
        })
      }
      if ((selectionSet || docChanged) && isWiki(prev) && !completionStatus(state) &&
          transactions.some(t => t.isUserEvent("select") || t.isUserEvent("undo") || t.isUserEvent("delete")) &&
          (prev[wiki].tag ? tagPrefix(state) : context(state))) {
        queueMicrotask(() => { if (view.hasFocus && view.state === state) startCompletion(view) })
      }
    }),
  ]
}

const suggestionTheme = EditorView.baseTheme({
  ".cm-tooltip.cm-tooltip-autocomplete:has(.cm-lp-choice)": {
    background: "light-dark(#fff, #1c1c1c)", color: "inherit", padding: "0",
    border: "1px solid var(--cm-lp-border,#8885)", borderRadius: "8px",
    boxShadow: "0 1px 2px #0002, 0 3px 7px #0003, 0 15px 30px #0004",
    maxWidth: "min(500px,92vw)", font: "15px/1.3 -apple-system, system-ui, sans-serif",
    transform: "translateY(5px)",
    "&.cm-tooltip-above": { transform: "translateY(-5px)" },
    "& > ul": {
      font: "inherit", minWidth: "0", maxWidth: "100%", boxSizing: "border-box", padding: "6px",
      maxHeight: "min(298px,40vh)", overscrollBehavior: "contain",
    },
    "&:has(.cm-lp-file) > ul": { maxHeight: "min(266px,40vh)" },
    "&:has(.cm-lp-file)::after": {
      content: "'# to link heading    ^ to link blocks    | to change display text'",
      display: "block", fontSize: "12px", whiteSpace: "pre-wrap", color: "var(--cm-lp-muted,#888)", padding: "8px",
    },
  },
  ".cm-tooltip-autocomplete ul li.cm-lp-choice": {
    padding: "6px 12px", marginBottom: "1px", borderRadius: "4px", position: "relative",
    lineHeight: "1.3", textOverflow: "ellipsis", overflow: "hidden", cursor: "default",
    '&[aria-selected="true"]': { background: "light-dark(#00000013,#ffffff11)", color: "inherit" },
    "& .cm-completionIcon": { display: "none" },
    "& .cm-lp-choice-hit": { position: "absolute", inset: "0" },
    "& .cm-completionDetail": {
      display: "block", fontSize: "12px", color: "var(--cm-lp-muted,#888)", fontStyle: "normal",
      margin: "0", overflow: "hidden", textOverflow: "ellipsis",
    },
    "&.cm-lp-heading-choice .cm-completionDetail": { float: "right", marginInlineStart: "16px", lineHeight: "19.5px" },
    "&.cm-lp-alias": { paddingInlineEnd: "42px" },
    "&.cm-lp-alias::after": {
      content: "''", position: "absolute", insetInlineEnd: "16px", top: "50%", transform: "translateY(-50%)",
      width: "16px", height: "16px", background: "var(--cm-lp-muted,#888)", pointerEvents: "none",
      mask: 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\'%3E%3Cpath d=\'M2 12Q2 8 6 8H13M10 5L13 8L10 11\' fill=\'none\' stroke=\'black\' stroke-width=\'1.2\' stroke-linecap=\'round\'/%3E%3C/svg%3E") center/contain no-repeat',
    },
  },
})
