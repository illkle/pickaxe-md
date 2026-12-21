import { EditorView } from "@codemirror/view"

export type Appearance = "auto" | "light" | "dark"

/** Keep the preset scoped to this editor even when other themes share a page. */
export function appearance(mode: Appearance) {
  return [
    EditorView.lineWrapping,
    EditorView.theme({
      "&": {
        colorScheme: mode === "auto" ? "light dark" : mode,
        "--cm-lp-text": "light-dark(#222, #dadada)",
        color: "var(--cm-lp-text)", backgroundColor: "light-dark(#fff, #1c1c1c)",
        "--cm-lp-muted": "light-dark(#5c5c5c, #b3b3b3)",
        "--cm-lp-faint": "light-dark(#ababab, #666)",
        "--cm-lp-border": "light-dark(#e4e4e4, #333)",
        "--cm-lp-accent": "light-dark(#8a5cf5, #a68af9)",
        "--cm-lp-interactive": "light-dark(#9873f7, #8a5cf5)",
        "--cm-lp-selection": "light-dark(color-mix(in srgb, var(--cm-lp-interactive) 20%, transparent), color-mix(in srgb, var(--cm-lp-interactive) 33%, transparent))",
      },
      ".cm-scroller": {
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        fontSize: "16px", lineHeight: "1.5", letterSpacing: "normal",
      },
      ".cm-content": {
        caretColor: "currentColor", paddingBlock: "0",
      },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "currentColor" },
      ".cm-content::selection, .cm-content ::selection, .cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
        backgroundColor: "var(--cm-lp-selection)",
      },
      ".cm-content .cm-lp-bullet::selection": { backgroundColor: "transparent" },
      ".cm-lp-mark": { color: "var(--cm-lp-faint)" },
      ".cm-lp-comment .cm-lp-complete": { color: "inherit" },
      ".cm-lp-comment": { color: "var(--cm-lp-faint)", opacity: "1" },
      ".cm-lp-comment :is(.cm-lp-strong,.cm-lp-em,.cm-lp-code,.cm-lp-highlight)": { color: "var(--cm-lp-text)" },
    }, { dark: mode === "dark" }),
  ]
}
