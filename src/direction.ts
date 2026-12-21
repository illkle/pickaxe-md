import { Facet, type SelectionRange } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"

export type TextFlow = "auto" | "ltr" | "rtl"
export const fixedDirection = Facet.define<Exclude<TextFlow, "auto">>()

// Neither a Markdown task status nor neutral punctuation determines the
// writing direction. Explicit Unicode marks do, even on an otherwise empty line.
const status = /^[\s>]*(?:[-*+]|\d+[.)]) \[.\] /
const firstStrong = /([\u200f\p{sc=Arabic}\p{sc=Hebrew}\p{sc=Syriac}\p{sc=Thaana}\p{sc=Nko}\p{sc=Samaritan}\p{sc=Mandaic}\p{sc=Adlam}])|[\u200e\p{L}\p{sc=Braille}]/u

export function textFlow(text: string, fallback: TextFlow = "auto"): TextFlow {
  const match = firstStrong.exec(text.replace(status, ""))
  return match ? match[1] ? "rtl" : "ltr" : fallback
}

// Hit testing the left or right edge of a mixed-direction line can land
// inside its final run. Prefer the actual Markdown endpoint when it lies
// on the same visual row, while retaining CodeMirror's wrap affinity.
export function visualEdge(view: EditorView, range: SelectionRange, end: boolean,
  hit = view.moveToLineBoundary(range, end, true)) {
  const edge = view.moveToLineBoundary(range, end, false)
  if (edge.head === range.head) return edge
  if (edge.head === hit.head) return hit
  const current = view.coordsAtPos(range.head, range.assoc || 1)
  const target = view.coordsAtPos(edge.head, end ? -1 : 1)
  return current && target && target.top < current.bottom && target.bottom > current.top ? edge : hit
}
