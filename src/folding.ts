import { EditorState, type StateEffect } from "@codemirror/state"
import { setPreviewMode } from "./index.js"
import { foldedRanges, unfoldEffect, foldGutter, foldKeymap, foldService, syntaxTree } from "@codemirror/language"
import { EditorView, keymap } from "@codemirror/view"
export { foldAll, toggleFold, unfoldAll } from "@codemirror/language"

/** Use Markdown's heading service, including its hierarchy of subsections. */
export const folding = [
  foldService.of((state, from, to) => {
    const indent = state.doc.lineAt(from).text.search(/\S/)
    if (indent < 0) return null
    const mark = syntaxTree(state).resolve(from + indent, 1)
    const item = mark.parent
    return mark.name === "ListMark" && item && item.to > to ? { from: to, to: item.to } : null
  }),
  EditorState.transactionExtender.of(tr => {
    if (!tr.effects.some(effect => effect.is(setPreviewMode) && effect.value === "source")) return null
    const effects: StateEffect<unknown>[] = []
    foldedRanges(tr.startState).between(0, tr.startState.doc.length, (from, to) => {
      effects.push(unfoldEffect.of({ from: tr.changes.mapPos(from), to: tr.changes.mapPos(to) }))
    })
    return { effects }
  }),
  foldGutter({ openText: "⌄", closedText: "›" }),
  keymap.of(foldKeymap),
  EditorView.baseTheme({
    ".cm-foldGutter": { color: "var(--cm-lp-muted, #888)" },
    ".cm-foldPlaceholder": { color: "inherit", background: "transparent", border: "none" },
  }),
]
