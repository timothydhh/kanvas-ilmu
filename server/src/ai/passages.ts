import type { BoardSnapshot, GraphNode, Id } from '../../../src/shared/types'
import { HttpError } from '../errors'
import type { ContextChunk } from './context'
import { chunkPages } from './extract/chunk'
import { EXTRACTOR_VERSION, type ExtractedPage } from './extract/index'
import { termMatch, tokenize } from './friend/search'
import type { AiCaller, ChunksPort, FileChunk } from './ports'

/** Most passages one expand prompt carries. The context builder also stops at its character budget. */
export const MAX_PASSAGES = 4
/** Most files read for one node. */
export const MAX_PASSAGE_FILES = 2

type LogError = (message: string, err: unknown) => void

export interface PassageQuery {
  /** Text the student highlighted in the node's brief: its words count as much as the title's. */
  selection?: string
  logError?: LogError
}

/**
 * Source passages for expanding a node (C1.1): stored text (C1.2) from the files the node cites (C1.6).
 * Passages on the pages it cites come first, then the ones that share the most words with it; a passage
 * that is neither is left out. A node that cites nothing borrows the files its box cites.
 * Never throws: a file with nothing stored, or one the caller can no longer read, adds nothing.
 */
export async function nodePassages(chunks: ChunksPort, caller: AiCaller, snapshot: BoardSnapshot, node: GraphNode, query: PassageQuery = {}): Promise<ContextChunk[]> {
  const own = node.sources ?? []
  const files = (own.length ? [...new Set(own.map((s) => s.fileId))] : boxFiles(snapshot, node)).slice(0, MAX_PASSAGE_FILES)
  if (!files.length) return []
  const cited = new Set(own.flatMap((s) => (s.page !== undefined ? [pageKey(s.fileId, s.page)] : [])))
  const terms = queryTerms(node, query.selection)
  const stored = await Promise.all(files.map((fileId) => readChunks(chunks, caller, fileId, query.logError)))
  return stored
    .flatMap((list, f) =>
      list.map((chunk) => ({ chunk, f, cited: chunk.page !== null && cited.has(pageKey(files[f], chunk.page)), score: score(chunk.text, terms) })),
    )
    .filter((r) => r.chunk.text.trim() && (r.cited || r.score > 0))
    .sort((a, b) => Number(b.cited) - Number(a.cited) || b.score - a.score || a.f - b.f || a.chunk.index - b.chunk.index)
    .slice(0, MAX_PASSAGES)
    .map(({ chunk }) => (chunk.page === null ? { text: chunk.text } : { page: chunk.page, text: chunk.text }))
}

/**
 * Stores the pages a map was just made from as the file's chunks, when nothing is stored for it yet, so expand
 * can quote them. A background extraction (`extract_file`) stores the whole file and replaces them. Never throws.
 */
export async function keepReadPages(chunks: ChunksPort, caller: AiCaller, fileId: Id, pages: readonly ExtractedPage[], logError?: LogError): Promise<void> {
  try {
    if (await chunks.list(caller, fileId)) return
    await chunks.replace(caller, fileId, EXTRACTOR_VERSION, chunkPages([...pages]))
  } catch (err) {
    if (!quiet(err)) logError?.('storing source passages failed', err)
  }
}

/** The file's stored chunks, or none when it has none or can't be read. Never throws. */
export async function readChunks(chunks: ChunksPort, caller: AiCaller, fileId: Id, logError?: LogError): Promise<FileChunk[]> {
  try {
    return (await chunks.list(caller, fileId))?.chunks ?? []
  } catch (err) {
    if (!quiet(err)) logError?.('reading source passages failed', err)
    return []
  }
}

// A file deleted since, or no longer shared with the caller, just has no passages.
const quiet = (err: unknown) => err instanceof HttpError && (err.code === 'not_found' || err.code === 'forbidden')

const pageKey = (fileId: Id, page: number) => `${page}:${fileId}`

/** The files the node's box cites, most cited first. */
function boxFiles(snapshot: BoardSnapshot, node: GraphNode): Id[] {
  if (node.clusterId === null) return []
  const count = new Map<Id, number>()
  for (const n of snapshot.nodes) {
    if (n.clusterId !== node.clusterId) continue
    for (const fileId of new Set((n.sources ?? []).map((s) => s.fileId))) count.set(fileId, (count.get(fileId) ?? 0) + 1)
  }
  return [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([fileId]) => fileId)
}

/** The node's words and their weights: the title and highlighted text count most. */
function queryTerms(node: GraphNode, selection?: string): Map<string, number> {
  const terms = new Map<string, number>()
  const add = (text: string | undefined, weight: number) => {
    if (!text) return
    const { words, compounds } = tokenize(text)
    for (const w of [...words, ...compounds]) if (w.length > 1) terms.set(w, Math.max(terms.get(w) ?? 0, weight))
  }
  add(node.title, 1)
  add(selection, 1)
  add(node.takeaway, 0.5)
  add(node.content?.slice(0, 400), 0.25)
  return terms
}

/** How many of the node's words a passage has, by weight. Close forms ("enzyme", "enzymes") count a little less. */
function score(text: string, terms: ReadonlyMap<string, number>): number {
  if (!terms.size) return 0
  const { words, compounds } = tokenize(text)
  const vocab = new Set([...words, ...compounds])
  // Only words with the same first two letters are compared, which keeps a long file fast.
  const byStart = new Map<string, string[]>()
  for (const w of vocab) {
    const list = byStart.get(w.slice(0, 2))
    if (list) list.push(w)
    else byStart.set(w.slice(0, 2), [w])
  }
  let total = 0
  for (const [term, weight] of terms) {
    if (vocab.has(term)) {
      total += weight
      continue
    }
    let best = 0
    for (const w of byStart.get(term.slice(0, 2)) ?? []) best = Math.max(best, termMatch(term, w))
    total += weight * best
  }
  return total
}
