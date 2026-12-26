// A visual still being written: what is whole of it so far. An answer's text arrives as it is
// written, so a visual's JSON is cut off somewhere. Each part is read once its last bracket is
// in, and the page draws those, so a visual grows as its agent writes it.

type Cut = { readonly end: number; readonly close: string }

// Where the text can be cut and closed: after the last whole part, or before the parts began.
function cut_last(text: string): Cut | null {
  const open: string[] = []
  let cut: Cut | null = null
  let in_words = false

  for (let at = 0; at < text.length; at += 1) {
    const mark = text[at]!
    if (in_words) {
      if (mark === '\\') at += 1
      else if (mark === '"') in_words = false
      continue
    }
    if (mark === '"') in_words = true
    else if (mark === '{') open.push('}')
    else if (mark === '[') open.push(']')
    else if (mark === '}' || mark === ']') {
      if (open.pop() !== mark) return null
      // A whole part, or the whole state: what holds it can be closed here.
      if (open.length >= 1 && open.length <= 2) {
        cut = { end: at + 1, close: [...open].reverse().join('') }
      }
    }
  }
  return cut
}

export function visual_drafted(text: string): unknown {
  const cut = cut_last(text)
  if (cut === null) return null
  try {
    return JSON.parse(text.slice(0, cut.end) + cut.close)
  } catch {
    return null
  }
}
