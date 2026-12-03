import { strToU8, zipSync, type Zippable } from 'fflate'
import type { AiFile } from '../ports'

// Small, valid documents built in memory, so extraction tests need no binary fixtures.

export const MIME = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  png: 'image/png',
  md: 'text/markdown',
  txt: 'text/plain',
} as const

export function aiFile(name: string, mimeType: string, bytes: Uint8Array, id = 'f1'): AiFile {
  return { id, name, mimeType, sizeBytes: bytes.byteLength, pageCount: null, bytes }
}

/**
 * A PDF with one entry per page. Each page is a list of lines in Helvetica; an empty string leaves
 * a blank line, which reads as a paragraph break. A page given as `[]` has no text at all.
 */
export function makePdf(pages: string[][]): Uint8Array {
  const objects: string[] = []
  const add = (body: string) => objects.push(body)
  add('<< /Type /Catalog /Pages 2 0 R >>')
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  pages.forEach((lines, i) => {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`)
    const body = lines.length ? `BT /F1 11 Tf 14 TL 72 740 Td ${lines.map((l) => `(${pdfString(l)}) Tj T*`).join(' ')} ET` : ''
    add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`)
  })

  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return latin1(out)
}

/** Slides as lists of paragraphs, stored as slide1.xml, slide2.xml, ... unless `files` names them. */
export function makePptx(slides: { paragraphs: string[]; notes?: string; file?: string }[], options: { order?: number[]; withoutPresentation?: boolean } = {}): Uint8Array {
  const files: Zippable = {
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
  }
  slides.forEach((s, i) => {
    const name = s.file ?? `slide${i + 1}.xml`
    const paras = s.paragraphs.map((p) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${xmlEscape(p)}</a:t></a:r></a:p>`).join('')
    files[`ppt/slides/${name}`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/>${paras}<a:p><a:fld id="{1}" type="slidenum"><a:t>${i + 1}</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    )
    if (s.notes !== undefined) {
      const notesName = `notesSlide${i + 1}.xml`
      files[`ppt/slides/_rels/${name}.rels`] = strToU8(
        `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/${notesName}"/></Relationships>`,
      )
      files[`ppt/notesSlides/${notesName}`] = strToU8(
        `<?xml version="1.0"?><p:notes xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree>` +
          `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp>` +
          `<p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${xmlEscape(s.notes)}</a:t></a:r></a:p></p:txBody></p:sp>` +
          `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum" idx="5"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:fld type="slidenum"><a:t>${i + 1}</a:t></a:fld></a:p></p:txBody></p:sp>` +
          `</p:spTree></p:cSld></p:notes>`,
      )
    }
  })
  if (!options.withoutPresentation) {
    // Presentation order: by default the order the slides were given in.
    const order = options.order ?? slides.map((_, i) => i)
    const ids = order.map((i, n) => `<p:sldId id="${256 + n}" r:id="rId${i + 10}"/>`).join('')
    files['ppt/presentation.xml'] = strToU8(`<?xml version="1.0"?><p:presentation xmlns:p="p" xmlns:r="r"><p:sldMasterIdLst/><p:sldIdLst>${ids}</p:sldIdLst></p:presentation>`)
    const rels = slides.map((s, i) => `<Relationship Target="slides/${s.file ?? `slide${i + 1}.xml`}" Id="rId${i + 10}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"/>`).join('')
    files['ppt/_rels/presentation.xml.rels'] = strToU8(`<?xml version="1.0"?><Relationships xmlns="r"><Relationship Id="rId1" Type="x/slideMaster" Target="slideMasters/slideMaster1.xml"/>${rels}</Relationships>`)
  }
  return zipSync(files)
}

/** A Word document with one paragraph per entry. */
export function makeDocx(paragraphs: string[]): Uint8Array {
  const body = paragraphs
    .map((p) => `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(p)}</w:t></w:r></w:p>`)
    .join('')
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types/>'),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="w"><w:body>${body}<w:sectPr/></w:body></w:document>`),
  })
}

function pdfString(s: string): string {
  return s.replace(/[\\()]/g, (c) => `\\${c}`)
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}
