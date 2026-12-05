/**
 * Minimal, dependency-free Markdown ⇄ HTML for the node document window
 * (Notion/Docs-style editor). The node's `content` stays a plain Markdown string
 * (the existing C-1 field — no contract change); the editor works on HTML and we
 * convert on open and on save.
 *
 * Scope is deliberately small — the formats a quick doc needs: H1/H2/H3,
 * bold, italic, inline code, bullet and numbered lists, blockquote, and
 * paragraphs. Everything is escaped, so pasted/typed angle brackets never inject
 * markup. Pure and unit-tested.
 */

export function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
}

/** Inline Markdown → HTML: **bold**, *italic*, `code`. Operates on already-escaped text. */
export function inlineMdToHtml(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
}

/**
 * Markdown document → HTML for a contentEditable. Block-level: headings, lists,
 * blockquotes, paragraphs. Blank lines separate blocks.
 */
export function mdToHtml(md: string): string {
  const lines = (md ?? '').replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let listType: 'ul' | 'ol' | null = null
  const closeList = () => { if (listType) { out.push(`</${listType}>`); listType = null } }

  for (const raw of lines) {
    const line = raw.trimEnd()
    if (line.trim() === '') { closeList(); continue }
    const inline = (t: string) => inlineMdToHtml(escapeHtml(t))

    const h = /^(#{1,3})\s+(.*)$/.exec(line)
    if (h) { closeList(); const n = h[1].length; out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue }

    const quote = /^>\s?(.*)$/.exec(line)
    if (quote) { closeList(); out.push(`<blockquote>${inline(quote[1])}</blockquote>`); continue }

    const ul = /^[-*]\s+(.*)$/.exec(line)
    if (ul) { if (listType !== 'ul') { closeList(); out.push('<ul>'); listType = 'ul' } out.push(`<li>${inline(ul[1])}</li>`); continue }

    const ol = /^\d+\.\s+(.*)$/.exec(line)
    if (ol) { if (listType !== 'ol') { closeList(); out.push('<ol>'); listType = 'ol' } out.push(`<li>${inline(ol[1])}</li>`); continue }

    closeList()
    out.push(`<p>${inline(line)}</p>`)
  }
  closeList()
  return out.join('')
}

/** Inline HTML → Markdown. */
function inlineHtmlToMd(html: string): string {
  return html
    .replace(/<\/?(strong|b)>/gi, '**')
    .replace(/<\/?(em|i)>/gi, '*')
    .replace(/<code>(.*?)<\/code>/gi, '`$1`')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '') // strip anything else
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

/**
 * HTML from the contentEditable → Markdown to store in `content`. Handles the
 * block tags the toolbar produces; unknown wrappers degrade to their text.
 */
export function htmlToMd(html: string): string {
  if (!html) return ''
  const blocks: string[] = []
  // Split into top-level block elements. The editor emits one block per line.
  const blockRe = /<(h1|h2|h3|blockquote|ul|ol|p|div)[^>]*>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  let matchedAny = false
  while ((m = blockRe.exec(html))) {
    matchedAny = true
    const tag = m[1].toLowerCase()
    const inner = m[2]
    if (tag === 'h1') blocks.push(`# ${inlineHtmlToMd(inner)}`)
    else if (tag === 'h2') blocks.push(`## ${inlineHtmlToMd(inner)}`)
    else if (tag === 'h3') blocks.push(`### ${inlineHtmlToMd(inner)}`)
    else if (tag === 'blockquote') blocks.push(`> ${inlineHtmlToMd(inner)}`)
    else if (tag === 'ul' || tag === 'ol') {
      const items = [...inner.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((li) => li[1])
      items.forEach((it, i) => blocks.push(`${tag === 'ul' ? '-' : `${i + 1}.`} ${inlineHtmlToMd(it)}`))
    } else {
      const text = inlineHtmlToMd(inner)
      if (text) blocks.push(text)
    }
  }
  if (!matchedAny) return inlineHtmlToMd(html)
  return blocks.filter((b) => b.trim() !== '').join('\n\n')
}
