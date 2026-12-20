import { markdown } from "@codemirror/lang-markdown"
import type { Extension } from "@codemirror/state"
import { TaskList } from "@lezer/markdown"
import { headings } from "./headings.js"
import { livePreview, type PreviewMode } from "./index.js"
import { inline } from "./inline.js"
import { lists } from "./lists.js"
import { tasks } from "./tasks.js"

export { previewMode, setPreviewMode, type PreviewMode } from "./index.js"

/** Use with livePreview() if the host already installs a Markdown language. */
export const coreFeatures = [headings, inline, lists, tasks] as const

/** A ready-to-use Markdown language and preview for everyday editing. */
export function core(options: { mode?: PreviewMode } = {}): Extension {
  return [
    markdown({ extensions: TaskList }),
    livePreview({ features: coreFeatures, mode: options.mode }),
  ]
}
