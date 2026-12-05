/**
 * A small text-only PDF, one page per string, so an eval can keep its course material as readable text in its JSON.
 * Standard Helvetica with WinAnsi encoding, no embedded fonts: characters outside Latin-1 become "?". The first line
 * of each page is set larger, as a heading. Long lines wrap at about 90 characters.
 */

const WRAP = 90
const LINES_PER_PAGE = 48

export function textPdf(pages: readonly string[]): Uint8Array {
  const pageIds = pages.map((_, i) => 4 + 2 * i)
  const objects = new Map<number, string>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`],
    [3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'],
  ])
  pages.forEach((text, i) => {
    const content = pageContent(text)
    objects.set(pageIds[i], `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`)
    objects.set(pageIds[i] + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  })

  // Every character is below 256, so string offsets are byte offsets.
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const id of [...objects.keys()].sort((a, b) => a - b)) {
    offsets[id] = out.length
    out += `${id} 0 obj\n${objects.get(id)}\nendobj\n`
  }
  const xref = out.length
  const count = Math.max(...objects.keys()) + 1
  out += `xref\n0 ${count}\n0000000000 65535 f \n`
  for (let id = 1; id < count; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Uint8Array.from(out, (c) => c.charCodeAt(0))
}

function pageContent(text: string): string {
  const lines = text.split('\n').flatMap(wrap).slice(0, LINES_PER_PAGE)
  const shown = lines.map((line, i) => `/F1 ${i === 0 ? 15 : 11} Tf (${escape(line)}) Tj T*`)
  return ['BT', '14 TL', '72 740 Td', ...shown, 'ET'].join('\n')
}

function wrap(line: string): string[] {
  if (line.length <= WRAP) return [line]
  const out: string[] = []
  let current = ''
  for (const word of line.split(' ')) {
    if (current && current.length + 1 + word.length > WRAP) {
      out.push(current)
      current = word
    } else current = current ? `${current} ${word}` : word
  }
  return current ? [...out, current] : out
}

const escape = (line: string) => [...line].map((c) => (c.charCodeAt(0) > 255 ? '?' : c)).join('').replace(/[\\()]/g, (c) => `\\${c}`)
