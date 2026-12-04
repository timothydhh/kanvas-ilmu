// Image headers built in memory, so vision tests need no binary fixtures. Only the parts a header reader looks at
// are real; the pixel data is filler, which no test decodes.

/** A complete 1 x 1 PNG, from Anthropic's vision guide. */
export const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const be16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff]
const le16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff]
const le24 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff]
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))

/** A PNG header of the given size, padded with `padding` filler bytes. */
export function png(width: number, height: number, padding = 0): Uint8Array {
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), ...ascii('IHDR'), ...be32(width), ...be32(height), 8, 2, 0, 0, 0, 0, 0, 0, 0]
  const out = new Uint8Array(head.length + padding)
  out.set(head)
  return out
}

/** A baseline JPEG (or progressive, with `sof: 0xc2`) whose frame header comes after an EXIF segment of `exifBytes`. */
export function jpeg(width: number, height: number, o: { exifBytes?: number; sof?: number } = {}): Uint8Array {
  const exif = o.exifBytes ? [0xff, 0xe1, ...be16(o.exifBytes + 2), ...new Array<number>(o.exifBytes).fill(0)] : []
  const frame = [0xff, o.sof ?? 0xc0, ...be16(17), 8, ...be16(height), ...be16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...be16(16), ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, ...exif, ...frame, 0xff, 0xda, 0, 2, 0xff, 0xd9])
}

export function gif(width: number, height: number): Uint8Array {
  return new Uint8Array([...ascii('GIF89a'), ...le16(width), ...le16(height), 0, 0, 0, 0x3b])
}

/** A WebP in one of its three layouts: lossy (VP8), lossless (VP8L) or extended (VP8X). */
export function webp(kind: 'VP8 ' | 'VP8L' | 'VP8X', width: number, height: number): Uint8Array {
  let chunk: number[]
  if (kind === 'VP8 ') chunk = [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)]
  else if (kind === 'VP8L') {
    const bits = ((width - 1) | ((height - 1) << 14)) >>> 0
    chunk = [0x2f, bits & 0xff, (bits >>> 8) & 0xff, (bits >>> 16) & 0xff, (bits >>> 24) & 0xff]
  } else chunk = [0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]
  const body = [...ascii('WEBP'), ...ascii(kind), ...le24(chunk.length), 0, ...chunk, 0, 0]
  return new Uint8Array([...ascii('RIFF'), ...le24(body.length), 0, ...body])
}
