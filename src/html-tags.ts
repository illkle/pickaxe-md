// Only classify tag tokens that Lezer has recognized. Recognition does
// not authorize rendering. The HTML extension has a separate allowlist.
const empty = new Set("area base br col embed hr img input link meta param source track wbr".split(" "))

// In Live Preview these elements split the line even when there is
// Markdown directly before the opening tag or after the closing tag.
export const flowTags = new Set(("article aside blockquote center div footer header h1 h2 h3 h4 h5 h6 hr " +
  "li main nav ol p pre section ul details summary table").split(" "))

export const textTags = new Set("a b blink code del em font i kbd mark s small span strong sub sup u".split(" "))

export function htmlTag(raw: string) {
  if (raw.endsWith("/>")) return null
  const name = /^<\/?([\w-]+)/.exec(raw)?.[1].toLowerCase()
  if (!name) return null
  return { name, depth: raw[1] === "/" ? -1 : empty.has(name) ? 0 : 1 }
}
