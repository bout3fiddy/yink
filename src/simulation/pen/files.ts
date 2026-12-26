// A film and a document as small as a file of one can be, for whoever puts one on a board. The
// film has no pictures in it: it says how large they are and how long it lasts.

const word = (value: number): number[] =>
  [24, 16, 8, 0].map((by) => Math.floor(value) >>> by & 255)
const letters = (text: string): number[] => [...text].map((one) => one.charCodeAt(0))
const box = (type: string, body: readonly number[]): number[] =>
  [...word(body.length + 8), ...letters(type), ...body]
const none = (count: number): number[] => Array.from({ length: count }, () => 0)

export type Film = { readonly width: number; readonly height: number; readonly seconds: number }

// `salt` tells it from another of the same size.
export function film(
  { width, height, seconds }: Film, salt: number, brand: 'isom' | 'qt  ' = 'isom',
): Uint8Array {
  const upright = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(word)
  const length = word(seconds * 1000)
  const head = box('mvhd', [...none(12), ...word(1000), ...length, ...none(80)])
  const track = box('tkhd', [...none(20), ...length, ...none(16), ...upright,
    ...word(width * 65536), ...word(height * 65536)])
  return new Uint8Array([
    ...box('ftyp', [...letters(brand), ...none(4), ...letters(brand)]),
    ...box('moov', [...head, ...box('trak', track)]), ...box('mdat', [...word(salt), ...none(200)]),
  ])
}

const box_at = (bytes: Uint8Array, type: string): number =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).indexOf(type, 0, 'latin1')

// What a player finds in a film: null for anything else.
export function film_read(bytes: Uint8Array): Film | null {
  if (box_at(bytes.subarray(0, 12), 'ftyp') !== 4) return null
  const [head, track] = [box_at(bytes, 'mvhd'), box_at(bytes, 'tkhd')]
  if (head < 0 || track < 0) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const size_at = track + 4 + 20 + 4 + 16 + 36
  if (size_at + 8 > bytes.length) return null
  return {
    width: view.getUint32(size_at) / 65536, height: view.getUint32(size_at + 4) / 65536,
    seconds: view.getUint32(head + 20) / Math.max(1, view.getUint32(head + 16)),
  }
}

export function document_pdf(salt: number): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n% ${salt}\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]>>endobj
trailer<</Root 1 0 R>>\n%%EOF\n`)
}
