/**
 * The web part of `ai.search` (U13): Wikipedia's free search API, asked only when the course material doesn't
 * cover a query. No key and no cost. The query is the only thing sent: no board, file or user.
 */

export interface WebHit {
  title: string
  /** Plain text. */
  snippet: string
  url: string
}

/** Looks a query up on the web. Throws when the site fails or times out; the caller goes on without it. */
export type WebSearch = (query: string, signal: AbortSignal) => Promise<WebHit[]>

export const WIKI_RESULTS = 3
export const WIKI_TIMEOUT_MS = 4_000
const SNIPPET_CHARS = 240
// Wikimedia asks API clients to say who they are. A product name only: nothing about the user.
const USER_AGENT = 'KNOT/0.1 (study app; server-side search)'

// Common Indonesian words that rarely appear in English. One is enough to ask the Indonesian Wikipedia.
const INDONESIAN = /\b(?:yang|dan|adalah|apa|apakah|itu|ini|dari|untuk|dengan|pada|dalam|bagaimana|mengapa|kenapa|jelaskan|pengertian|contoh|tentang|antara|cara|fungsi)\b/i

/** The Wikipedia to ask: Indonesian for a query in Indonesian, else English. */
export function wikiLanguage(query: string): 'en' | 'id' {
  return INDONESIAN.test(query) ? 'id' : 'en'
}

export function wikipediaSearch(fetchImpl: typeof fetch = fetch): WebSearch {
  return async (query, signal) => {
    const lang = wikiLanguage(query)
    const url = `https://${lang}.wikipedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=${WIKI_RESULTS}`
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, 'Api-User-Agent': USER_AGENT },
      signal: AbortSignal.any([signal, AbortSignal.timeout(WIKI_TIMEOUT_MS)]),
    })
    if (!res.ok) throw new Error(`Wikipedia search answered ${res.status}`)
    return wikiHits((await res.json()) as unknown, lang)
  }
}

/** The hits in a search/page answer. Anything not shaped like one is skipped. */
export function wikiHits(body: unknown, lang: 'en' | 'id'): WebHit[] {
  const pages = typeof body === 'object' && body !== null ? (body as { pages?: unknown }).pages : undefined
  if (!Array.isArray(pages)) return []
  return pages
    .flatMap((p: unknown) => {
      if (typeof p !== 'object' || p === null) return []
      const { key, title, excerpt, description } = p as Record<string, unknown>
      if (typeof key !== 'string' || typeof title !== 'string' || !key) return []
      const about = typeof description === 'string' ? plain(description) : ''
      const text = typeof excerpt === 'string' ? plain(excerpt) : ''
      const snippet = [about, text].filter(Boolean).join('. ').slice(0, SNIPPET_CHARS)
      return [{ title: plain(title), snippet, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(key)}` }]
    })
    .slice(0, WIKI_RESULTS)
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#039': "'" }

/** The excerpt marks matches with <span> tags and escapes characters; the client shows plain text. */
function plain(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#0?39);/g, (_, name: string) => ENTITIES[name] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}
