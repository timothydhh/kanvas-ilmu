import { ExtractError, type ExtractFailure } from '../extract/core'
import { ModelError, type ImageMediaType, type ModelImage, type ModelMessage } from '../model'
import type { AiFile } from '../ports'

/**
 * Anthropic's limits for base64 images, from its vision guide (platform.claude.com/docs/en/build-with-claude/vision,
 * read 2026-12-04). The SDK's `BetaBase64ImageSource` accepts the same four media types. A second vision provider
 * may need its own numbers; until then these are the ones every image is held to.
 */
export const IMAGE_LIMITS = {
  /** 10 MB per image, counted on the base64 text. Read as 10,000,000 so it holds whichever megabyte the guide means. */
  maxBase64Chars: 10_000_000,
  /** 8000 x 8000 px. Anything past the model's own resolution (1568 or 2576 px) is scaled down by the API, not refused. */
  maxSide: 8_000,
  /** The API takes 100 or 600, but past 20 a stricter, unstated size limit applies to every image, so we stop at 20. */
  maxImages: 20,
  /** A whole request is at most 128 MB; this leaves room for the text around the images. */
  maxTotalBase64Chars: 100_000_000,
} as const

/** The most bytes an image can have and still fit `maxBase64Chars` once encoded: 7.5 MB. */
export const MAX_IMAGE_BYTES = (IMAGE_LIMITS.maxBase64Chars / 4) * 3

export interface ImageInfo {
  mediaType: ImageMediaType
  width: number
  height: number
}

type Inspected = { ok: true; image: ImageInfo } | { ok: false; reason: ExtractFailure; why: string }

/**
 * Format and size come from the image's own header, never from its name or stated type: the API refuses
 * an image whose bytes don't match the media type sent with it. `why` follows a subject, such as the file name.
 */
export function inspectImage(bytes: Uint8Array): Inspected {
  const mediaType = imageTypeOf(bytes)
  if (!mediaType) return { ok: false, reason: 'unsupported', why: "isn't a PNG, JPEG, WebP or GIF image, so it can't be read. Save it as one of those and upload it again." }
  const size = imageSize(bytes, mediaType)
  if (!size) return { ok: false, reason: 'unreadable', why: "looks damaged, so it can't be read. Save it again and upload the new copy." }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, reason: 'too_large', why: `is too large to read (${megabytes(bytes.byteLength)}). Images up to ${megabytes(MAX_IMAGE_BYTES)} work: save it as a JPEG, or take a smaller screenshot.` }
  }
  if (Math.max(size.width, size.height) > IMAGE_LIMITS.maxSide) {
    return { ok: false, reason: 'too_large', why: `is too large to read (${size.width} x ${size.height} pixels). Images up to ${IMAGE_LIMITS.maxSide} pixels on each side work: crop it or scale it down.` }
  }
  return { ok: true, image: { mediaType, ...size } }
}

/** An uploaded image, checked against the limits, ready for a model turn. Throws ExtractError naming the file. */
export function imageForModel(file: AiFile): ModelImage {
  const inspected = inspectImage(file.bytes)
  if (!inspected.ok) throw new ExtractError(inspected.reason, `${file.name} ${inspected.why}`)
  const { bytes } = file
  return { mediaType: inspected.image.mediaType, data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') }
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * What an adapter runs before images leave the server, so a request over the provider's limits fails here,
 * with a message the student can act on, instead of as a provider 400 after the upload.
 */
export function checkImages(messages: readonly ModelMessage[]): void {
  let count = 0
  let total = 0
  for (const message of messages) {
    for (const image of message.images ?? []) {
      // A bug in our code, not something the student sent: only user turns carry images.
      if (message.role !== 'user') throw new Error('images can only be sent in a user turn')
      count++
      total += image.data.length
      if (image.data.length > IMAGE_LIMITS.maxBase64Chars) {
        throw new ModelError('input_unreadable', `This image is too large to read. Images up to ${megabytes(MAX_IMAGE_BYTES)} work: save it as a JPEG, or take a smaller screenshot.`)
      }
      if (image.data.length % 4 || !BASE64.test(image.data)) throw new ModelError('input_unreadable', 'This image could not be read: its data is not base64.')
      const inspected = inspectImage(Buffer.from(image.data, 'base64'))
      if (!inspected.ok) throw new ModelError('input_unreadable', `This image ${inspected.why}`)
      if (inspected.image.mediaType !== image.mediaType) throw new ModelError('input_unreadable', `This image could not be read: it is not the ${image.mediaType} it says it is.`)
    }
  }
  if (count > IMAGE_LIMITS.maxImages) throw new ModelError('input_unreadable', `Too many images: at most ${IMAGE_LIMITS.maxImages} can be read at once.`)
  if (total > IMAGE_LIMITS.maxTotalBase64Chars) throw new ModelError('input_unreadable', 'These images are too large to read together. Send fewer at a time.')
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function imageTypeOf(b: Uint8Array): ImageMediaType | null {
  if (PNG_SIGNATURE.every((v, i) => b[i] === v)) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'image/gif'
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp'
  return null
}

/** Width and height from the header. Null when the header is cut short or names a zero size. */
function imageSize(b: Uint8Array, type: ImageMediaType): { width: number; height: number } | null {
  const size = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null)
  switch (type) {
    case 'image/png':
      // The IHDR chunk always comes first: length, type, then width and height.
      return b.length >= 24 && ascii(b, 12, 16) === 'IHDR' ? size(u32be(b, 16), u32be(b, 20)) : null
    case 'image/gif':
      return b.length >= 10 ? size(u16le(b, 6), u16le(b, 8)) : null
    case 'image/webp':
      return webpSize(b, size)
    case 'image/jpeg':
      return jpegSize(b, size)
  }
}

type Size = (width: number, height: number) => { width: number; height: number } | null

// The three WebP layouts: lossy (VP8), lossless (VP8L) and extended (VP8X, which holds the canvas size).
function webpSize(b: Uint8Array, size: Size) {
  switch (ascii(b, 12, 16)) {
    case 'VP8 ':
      if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null
      return size(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff)
    case 'VP8L': {
      if (b.length < 25 || b[20] !== 0x2f) return null
      const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
    case 'VP8X':
      if (b.length < 30) return null
      return size((b[24] | (b[25] << 8) | (b[26] << 16)) + 1, (b[27] | (b[28] << 8) | (b[29] << 16)) + 1)
    default:
      return null
  }
}

// Walks the segments to the first start-of-frame marker, which holds the size. EXIF data can put it far in.
function jpegSize(b: Uint8Array, size: Size) {
  let i = 2
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]
    if (marker === 0xff) {
      i++ // fill byte
      continue
    }
    // Markers with no length after them.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    // The image data or the end came before any frame header.
    if (marker === 0xd9 || marker === 0xda) return null
    const length = u16be(b, i + 2)
    if (length < 2) return null
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (frame) return i + 9 <= b.length ? size(u16be(b, i + 7), u16be(b, i + 5)) : null
    i += 2 + length
  }
  return null
}

function ascii(b: Uint8Array, start: number, end: number): string {
  return end <= b.length ? String.fromCharCode(...b.subarray(start, end)) : ''
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1]
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8)
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
