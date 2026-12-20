import { Facet, type Extension } from "@codemirror/state"

// A nested editor can reuse the host's parser, inline features and editing
// preferences without importing a preset or recursively mounting block widgets.
export const inlineEditor = Facet.define<() => Extension>()
