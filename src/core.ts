import { markdown } from "@codemirror/lang-markdown"
import type { Extension } from "@codemirror/state"
import { appearance, type Appearance } from "./appearance.js"
import { blocks } from "./blocks.js"
import { editorOptions, type EditorOptions } from "./editor.js"
import { headings } from "./headings.js"
import { livePreview, type PreviewMode } from "./index.js"
import { inline } from "./inline.js"
import { links, type LinkOptions } from "./links.js"
import { lists } from "./lists.js"
import { coreSyntax } from "./syntax.js"
import { tasks } from "./tasks.js"

export { previewMode, setPreviewMode, type PreviewMode } from "./index.js"
export { coreSyntax } from "./syntax.js"

const formatting = [headings, inline, lists, tasks, blocks] as const
export const coreFeatures = [...formatting, links()] as const

export interface CoreOptions extends EditorOptions, LinkOptions {
  mode?: PreviewMode
  appearance?: Appearance | false
}

/** A ready-to-use Markdown language and preview for everyday editing. */
export function core(options: CoreOptions = {}): Extension {
  return [
    markdown({ extensions: coreSyntax, addKeymap: options.shortcuts !== false }),
    livePreview({ features: [...formatting, links(options)], mode: options.mode }),
    options.appearance === false ? [] : appearance(options.appearance ?? "auto"),
    editorOptions({ readableLineLength: options.appearance === false ? undefined : 80, ...options }),
  ]
}
