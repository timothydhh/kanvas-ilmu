import { describe, expect, it } from 'vitest'
import { ExtractError } from '../extract/core'
import { aiFile, makePdf, MIME } from '../extract/testFiles'
import { ModelError, type ModelImage, type ModelMessage } from '../model'
import { checkImages, IMAGE_LIMITS, imageForModel, inspectImage, MAX_IMAGE_BYTES } from './image'
import { gif, jpeg, png, TINY_PNG_BASE64, webp } from './testImages'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const turn = (...images: ModelImage[]): ModelMessage => ({ role: 'user', content: 'Material: the image above.', images })

function refusal(run: () => unknown): unknown {
  try {
    run()
  } catch (err) {
    return err
  }
  throw new Error('expected a refusal')
}

describe('inspectImage', () => {
  it.each([
    ['a PNG', png(1280, 720), 'image/png', 1280, 720],
    ['the PNG from the vision guide', new Uint8Array(Buffer.from(TINY_PNG_BASE64, 'base64')), 'image/png', 1, 1],
    ['a baseline JPEG', jpeg(4032, 3024), 'image/jpeg', 4032, 3024],
    ['a JPEG whose frame header comes after 60 KB of EXIF', jpeg(800, 600, { exifBytes: 60_000 }), 'image/jpeg', 800, 600],
    ['a progressive JPEG', jpeg(640, 480, { sof: 0xc2 }), 'image/jpeg', 640, 480],
    ['a GIF', gif(320, 200), 'image/gif', 320, 200],
    ['a lossy WebP', webp('VP8 ', 1024, 768), 'image/webp', 1024, 768],
    ['a lossless WebP', webp('VP8L', 1000, 3000), 'image/webp', 1000, 3000],
    ['an extended WebP', webp('VP8X', 7000, 40), 'image/webp', 7000, 40],
  ])('reads the format and size of %s from its header', (_label, bytes, mediaType, width, height) => {
    expect(inspectImage(bytes)).toEqual({ ok: true, image: { mediaType, width, height } })
  })

  it.each([
    ['HEIC', new Uint8Array([0, 0, 0, 24, ...Buffer.from('ftypheic')])],
    ['BMP', new Uint8Array([...Buffer.from('BM'), 0, 0, 0, 0])],
    ['SVG', new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))],
    ['PDF', makePdf([['Not an image']])],
  ])('refuses %s as a format the model does not take', (_label, bytes) => {
    expect(inspectImage(bytes)).toMatchObject({ ok: false, reason: 'unsupported', why: expect.stringContaining("isn't a PNG, JPEG, WebP or GIF image") })
  })

  it('calls an image cut off before its size damaged', () => {
    expect(inspectImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toMatchObject({ ok: false, reason: 'unreadable' })
    expect(inspectImage(jpeg(10, 10).subarray(0, 24))).toMatchObject({ ok: false, reason: 'unreadable' })
    expect(inspectImage(png(0, 10))).toMatchObject({ ok: false, reason: 'unreadable' })
  })

  it('refuses an image over the per-image byte or pixel limit', () => {
    expect(inspectImage(png(100, 100, MAX_IMAGE_BYTES))).toEqual({
      ok: false,
      reason: 'too_large',
      why: 'is too large to read (7.5 MB). Images up to 7.5 MB work: save it as a JPEG, or take a smaller screenshot.',
    })
    expect(inspectImage(png(100, 100, MAX_IMAGE_BYTES - 33)).ok).toBe(true)
    expect(inspectImage(png(8001, 100))).toEqual({
      ok: false,
      reason: 'too_large',
      why: 'is too large to read (8001 x 100 pixels). Images up to 8000 pixels on each side work: crop it or scale it down.',
    })
    expect(inspectImage(jpeg(100, 8000)).ok).toBe(true)
  })
})

describe('imageForModel', () => {
  it('encodes the bytes and takes the media type from them, not from the stated type', () => {
    const bytes = jpeg(800, 600)
    expect(imageForModel(aiFile('photo.png', MIME.png, bytes))).toEqual({ mediaType: 'image/jpeg', data: b64(bytes) })
  })

  it('names the file in what it refuses', () => {
    const err = refusal(() => imageForModel(aiFile('IMG_0042.heic', 'image/heic', new Uint8Array([0, 0, 0, 24, ...Buffer.from('ftypheic')]))))
    expect(err).toBeInstanceOf(ExtractError)
    expect(err).toMatchObject({ reason: 'unsupported', message: "IMG_0042.heic isn't a PNG, JPEG, WebP or GIF image, so it can't be read. Save it as one of those and upload it again." })
  })
})

describe('checkImages', () => {
  it('passes images within the limits, and turns without any', () => {
    expect(() => checkImages([turn({ mediaType: 'image/png', data: TINY_PNG_BASE64 }), { role: 'assistant', content: 'ok' }])).not.toThrow()
    expect(() => checkImages([turn(...Array.from({ length: IMAGE_LIMITS.maxImages }, () => ({ mediaType: 'image/gif' as const, data: b64(gif(2, 2)) })))])).not.toThrow()
  })

  it.each([
    ['too large', { mediaType: 'image/png' as const, data: 'A'.repeat(IMAGE_LIMITS.maxBase64Chars + 4) }, 'This image is too large to read.'],
    ['not base64', { mediaType: 'image/png' as const, data: `${TINY_PNG_BASE64.slice(0, -4)}!!!!` }, 'its data is not base64'],
    ['wider than 8000 pixels', { mediaType: 'image/png' as const, data: b64(png(9000, 10)) }, '(9000 x 10 pixels)'],
    ['labelled with the wrong type', { mediaType: 'image/webp' as const, data: TINY_PNG_BASE64 }, 'it is not the image/webp it says it is'],
    ['not an image at all', { mediaType: 'image/png' as const, data: b64(new Uint8Array(Buffer.from('hello world!'))) }, "isn't a PNG, JPEG, WebP or GIF"],
  ])('refuses an image that is %s as input_unreadable', (_label, image, message) => {
    const err = refusal(() => checkImages([turn(image)]))
    expect(err).toBeInstanceOf(ModelError)
    expect(err).toMatchObject({ code: 'input_unreadable', retryable: false, message: expect.stringContaining(message) })
  })

  it('refuses more images than one request should carry', () => {
    const many = Array.from({ length: IMAGE_LIMITS.maxImages + 1 }, () => ({ mediaType: 'image/png' as const, data: TINY_PNG_BASE64 }))
    expect(refusal(() => checkImages([turn(...many)]))).toMatchObject({ code: 'input_unreadable', message: 'Too many images: at most 20 can be read at once.' })
  })

  it('refuses images that are each within the limit but too large together', () => {
    // One string shared by every image, so the test holds about 10 MB, not 110.
    const big = { mediaType: 'image/png' as const, data: b64(png(100, 100, MAX_IMAGE_BYTES - 100)) }
    const err = refusal(() => checkImages([turn(...Array.from({ length: 11 }, () => big))]))
    expect(err).toMatchObject({ code: 'input_unreadable', message: 'These images are too large to read together. Send fewer at a time.' })
  })

  it('treats an image on an assistant turn as a bug, not as bad input', () => {
    const err = refusal(() => checkImages([{ role: 'assistant', content: 'x', images: [{ mediaType: 'image/png', data: TINY_PNG_BASE64 }] }]))
    expect(err).not.toBeInstanceOf(ModelError)
    expect(err).toBeInstanceOf(Error)
  })
})
