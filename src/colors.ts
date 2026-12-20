// Read both highlight spellings. New colors are written as circles.
export const palette = [
  ["Default", "", "", "#e0ac00", "#e0de71"],
  ["Red", "🔴", "🟥", "#e93147", "#fb464c"],
  ["Orange", "🟠", "🟧", "#ec7500", "#e9973f"],
  ["Yellow", "🟡", "🟨", "#e0ac00", "#e0de71"],
  ["Green", "🟢", "🟩", "#08b94e", "#44cf6e"],
  ["Blue", "🔵", "🟦", "#086ddd", "#027aff"],
  ["Purple", "🟣", "🟪", "#7852ee", "#a882ff"],
].map(([label, symbol, square, light, dark]) => ({
  label, symbol, square,
  color: "light-dark(" + light + "," + dark + ")",
  background: "light-dark(" + light + "4d," + dark + "4d)",
}))

export function highlightColor(prefix: string) {
  return palette.find(item => item.symbol === prefix || item.square === prefix) ?? palette[0]
}
