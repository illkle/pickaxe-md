import { keymap } from "@codemirror/view"
import type { MarkdownExtension } from "@lezer/markdown"
import { indentUnit } from "@codemirror/language"
import { listPaste, pasteSupport } from "./paste.js"
import { paragraph } from "./paragraph.js"
import { orderedLists, pasteList } from "./list-editing.js"
import { markdown } from "@codemirror/lang-markdown"
import { EditorState, Prec, type Extension } from "@codemirror/state"
import { appearance, type Appearance } from "./appearance.js"
import { blocks, inlineComments } from "./blocks.js"
import { editorOptions, type EditorOptions } from "./editor.js"
import { headings } from "./headings.js"
import { livePreview, type PreviewMode, type PreviewFeature } from "./index.js"
import { inline } from "./inline.js"
import { inlineEditor } from "./inline-editor.js"
import { links, type LinkOptions } from "./links.js"
import { lists, listKeys, listMovement } from "./lists.js"
import { syntaxMovement } from "./syntax-motion.js"
import { indentedCode } from "./indented-code.js"
import { coreSyntax } from "./syntax.js"
import { sourceText } from "./source.js"
import { tasks } from "./tasks.js"

export { previewMode, setPreviewMode, type PreviewMode } from "./index.js"
export { coreSyntax } from "./syntax.js"

// Embedded language support supplies syntax colors. Word selection and
// deletion should still use Markdown boundaries inside HTML and code.
const markdownWords = EditorState.languageData.of(() => [{ wordChars: "" }])

const formatting = [headings, inline, lists, tasks, blocks] as const
export const coreFeatures = [...formatting, links()] as const

export interface CoreFeature extends PreviewFeature {
  syntax?: MarkdownExtension
  /** Safe to reuse in an inline-only subeditor. */
  inline?: boolean
  /** Run the decorators in Source too. They must keep all text visible in this mode. */
  source?: boolean
}

export interface CoreOptions extends EditorOptions, LinkOptions {
  features?: readonly CoreFeature[]
  codeLanguages?: NonNullable<Parameters<typeof markdown>[0]>["codeLanguages"]
  mode?: PreviewMode
  appearance?: Appearance | false
}

/** A ready-to-use Markdown language and preview for everyday editing. */
export function core(options: CoreOptions = {}): Extension {
  const extra = options.features ?? []
  const syntax = extra.map(feature => feature.syntax ?? [])
  const parser: ReturnType<typeof markdown> = markdown({ extensions: [indentedCode(() => parser.language.parser), coreSyntax, ...syntax], codeLanguages: options.codeLanguages, addKeymap: false, pasteURLAsLink: false })
  const externalLinks = links(options)
  const movement = options.shortcuts === false ? [] : keymap.of([...listMovement, ...syntaxMovement])
  let nested: Extension | undefined
  return [
    options.shortcuts === false ? [] : [Prec.high(keymap.of([...listKeys, { key: "Mod-l", run: view => paragraph(view, "taskList") }])), indentUnit.of("\t"), orderedLists],
    markdownWords, parser, pasteSupport, listPaste.of(pasteList),
    livePreview({ features: [...formatting, externalLinks, ...extra], mode: options.mode,
      sourceFeatures: [headings, sourceText, externalLinks, ...extra.filter(f => f.source)] }),
    inlineEditor.of(() => nested ??= [
      markdownWords, parser.language,
      livePreview({ features: [inline, inlineComments, externalLinks, ...extra.filter(f => f.inline)] }),
      movement,
      editorOptions({ ...options, indentationGuides: false, lineNumbers: false, readableLineLength: 0 }),
    ]),
    options.appearance === false ? [] : appearance(options.appearance ?? "auto"),
    movement,
    editorOptions({ readableLineLength: options.appearance === false ? undefined : 80, ...options }),
  ]
}
