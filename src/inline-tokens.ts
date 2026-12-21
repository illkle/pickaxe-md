// An address can end in a query or a fragment without a slash after the
// host. A balanced pair of parentheses belongs to the URL. A surrounding
// parenthesis and sentence punctuation stay outside the clickable range.
const webStart = /www\.|(?:https?|mailto|ftp|sftp|ssh|file|wss?|tel|sms|webcal|magnet|telnet|ircs?|news):/iy
const mail = /[\p{L}\p{N}][\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~-]*(?:\.[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z\d-]+\.)+[a-z]{2,}\b/iuy
export function addressEnd(text: string, start: number, canEmail: boolean) {
  webStart.lastIndex = start
  const prefix = webStart.exec(text)
  if (!prefix) {
    if (!canEmail) return -1
    mail.lastIndex = start
    return mail.test(text) ? mail.lastIndex : -1
  }
  let end = webStart.lastIndex
  if (text[end] === ":" && !prefix[0].endsWith(".")) return -1
  for (;;) {
    while (end < text.length && !/[\s<>()]/.test(text[end])) end++
    if (text[end] !== "(") break
    let next = end + 1
    while (next < text.length && !/[\s<>()]/.test(text[next])) next++
    if (text[next] !== ")") break
    end = next + 1
  }
  while (end > webStart.lastIndex && /[?!.,:;*'"`’‘“”«»\]}]/.test(text[end - 1])) end--
  if (end < webStart.lastIndex + 2 || end === webStart.lastIndex + 2 && text.startsWith("//", webStart.lastIndex)) return -1
  return end
}

// The first token in an indented code block can still be an escape,
// reference, comment opener or URL. Everything after it is literal code.
export function codePrefix(text: string) {
  const marker = /^(?:!?\[\[(?=.*?\]\])|\[\^(?=[^\]\s]*\])|\^\[|%%|\\(?=.))/.exec(text)
  if (marker) return { marker: marker[0], length: marker[0].length }
  const end = addressEnd(text, 0, text.includes("@"))
  return end > 0 ? { marker: "url", length: end } : null
}

// A wiki opener tokenized on the first row of indented code can
// continue after a blank. Keep these offsets local to the code block.
// They never become link destinations or request external resources.
export function* codeLabels(text: string) {
  for (const match of text.matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
    const from = match.index, end = from + match[0].length - 2
    const pipe = match[1].indexOf("|")
    yield { from, start: from + 2, pipe: pipe < 0 ? -1 : from + 2 + pipe, end, to: end + 2 }
  }
}
