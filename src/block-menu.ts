import { Facet } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { MenuItem } from "./menu.js"

interface BlockTarget {
  readonly from: number
  readonly to: number
  readonly value: string
}

export interface ImageMenuTarget extends BlockTarget {
  readonly kind: "image"
  /** Explicit dimensions in the image label, independent of CSS and device scale. */
  readonly width?: number
  readonly height?: number
}

export type BlockMenuTarget = ImageMenuTarget | (BlockTarget & { readonly kind: "callout" })
interface BlockMenu {
  target: BlockMenuTarget
  items: MenuItem[]
}

// Optional renderers supply commands for their own Markdown. A host popup
// can take focus, in which case a table cell may need to reopen on demand.
export const blockMenus = Facet.define<(view: EditorView, element: Element, restore?: () => EditorView | undefined) =>
  BlockMenu | undefined>()

export function blockMenu(view: EditorView, element?: Element, restore?: () => EditorView | undefined) {
  for (const resolve of view.state.facet(blockMenus)) {
    const menu = resolve(view, element ?? view.contentDOM, restore)
    if (menu) return menu
  }
  return undefined
}

export const imageLabels = { copyImage: "Copy image", removeImage: "Remove image", resetImageSize: "Reset size" }
export type ImageCommand = keyof typeof imageLabels
export function isImageCommand(id: string): id is ImageCommand { return Object.hasOwn(imageLabels, id) }
export function runImageCommand(menu: BlockMenu | undefined, command: ImageCommand) {
  const item = menu?.items.find(i => i.id === command)
  if (item?.disabled || !item?.run) return false
  item.run()
  return true
}
