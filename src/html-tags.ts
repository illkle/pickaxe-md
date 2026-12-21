// Only classify tag tokens that Lezer has recognized. Recognition does
// not authorize rendering. The HTML extension has a separate allowlist.
const empty = new Set("area base br col embed hr img input link meta param source track wbr".split(" "))

export function htmlTag(raw: string) {
  if (raw.endsWith("/>")) return null
  const name = /^<\/?([\w-]+)/.exec(raw)?.[1].toLowerCase()
  if (!name) return null
  return { name, depth: raw[1] === "/" ? -1 : empty.has(name) ? 0 : 1 }
}
