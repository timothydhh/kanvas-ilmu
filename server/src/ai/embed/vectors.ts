import { createHash } from 'node:crypto'
import type { BoardSnapshot, Cluster, GraphNode, Id } from '../../../../src/shared/types'
import type { ModelUsage } from '../model'
import type { Embedder, Vector } from './embedder'

/** Cosine similarity, -1 to 1. 0 when either vector is all zeros (a blank text). */
export function cosine(a: Vector, b: Vector): number {
  if (a.length !== b.length) throw new Error(`vectors of length ${a.length} and ${b.length} can't be compared`)
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

// ---------------------------------------------------------------- what gets embedded

// Enough of the content to say what the node is about; the title, type and takeaway carry most of it.
const NODE_CONTENT_CHARS = 500
const ENUMERATION = /^\s*\d+[.)]\s+/

/**
 * The text a node is embedded as: title, type, takeaway, then the start of its content, one per line.
 * No labels like "Title:", which every node would share and which would pull all vectors together.
 */
export function nodeText(node: GraphNode): string {
  const content = node.content?.replace(/\s+/g, ' ').trim()
  const start = content && content.length > NODE_CONTENT_CHARS ? `${content.slice(0, NODE_CONTENT_CHARS).replace(/\s+\S*$/, '')}...` : content
  return [node.title, node.type, node.takeaway, start]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join('\n')
}

/** A box is embedded as its name, without list numbering ("2. Optics" → "Optics"). */
export function clusterText(cluster: Cluster): string {
  return cluster.name.replace(ENUMERATION, '').trim()
}

// ---------------------------------------------------------------- cache

/**
 * Vectors by (model, dimensions, text hash), so a board's nodes are embedded once and only edited nodes
 * again. Least recently used vectors go first once `maxBytes` is reached. In-process only: Track B is
 * asked for persistent storage (C2.2 handoff), which a restart or a second machine needs.
 */
export class EmbeddingCache {
  // A Map iterates in insertion order, so re-inserting on use keeps the least recently used first.
  private readonly entries = new Map<string, Vector>()
  private bytes = 0

  constructor(readonly maxBytes = 32 * 1024 * 1024) {}

  static key(embedder: Pick<Embedder, 'model' | 'dimensions'>, text: string): string {
    return `${embedder.model}\u0000${embedder.dimensions}\u0000${createHash('sha256').update(text).digest('base64url')}`
  }

  get(key: string): Vector | undefined {
    const v = this.entries.get(key)
    if (v) {
      this.entries.delete(key)
      this.entries.set(key, v)
    }
    return v
  }

  set(key: string, vector: Vector): void {
    const old = this.entries.get(key)
    if (old) {
      this.bytes -= old.byteLength
      this.entries.delete(key)
    }
    if (vector.byteLength > this.maxBytes) return
    this.entries.set(key, vector)
    this.bytes += vector.byteLength
    for (const [k, v] of this.entries) {
      if (this.bytes <= this.maxBytes) break
      this.entries.delete(k)
      this.bytes -= v.byteLength
    }
  }

  get size(): number {
    return this.entries.size
  }
}

export interface EmbedOptions {
  cache?: EmbeddingCache
  signal?: AbortSignal
}

/**
 * Vectors for `texts`, in order, asking the embedder only for texts it hasn't seen (each once).
 * `usage` is null when every vector came from the cache, so nothing was spent.
 */
export async function embedTexts(embedder: Embedder, texts: readonly string[], options: EmbedOptions = {}): Promise<{ vectors: Vector[]; usage: ModelUsage | null }> {
  const keys = texts.map((t) => EmbeddingCache.key(embedder, t))
  const found = new Map<string, Vector>()
  /** Cache key → text, for texts to send. */
  const missing = new Map<string, string>()
  keys.forEach((key, i) => {
    if (found.has(key) || missing.has(key)) return
    const hit = options.cache?.get(key)
    if (hit) found.set(key, hit)
    else missing.set(key, texts[i])
  })

  let usage: ModelUsage | null = null
  if (missing.size) {
    const missingKeys = [...missing.keys()]
    const result = await embedder.embed([...missing.values()], options.signal)
    usage = result.usage
    result.vectors.forEach((v, i) => {
      found.set(missingKeys[i], v)
      options.cache?.set(missingKeys[i], v)
    })
  }
  return { vectors: keys.map((k) => found.get(k)!), usage }
}

export interface BoardVectors {
  nodes: Map<Id, Vector>
  /** Empty unless asked for. */
  clusters: Map<Id, Vector>
  /** The `extraTexts` vectors, in order. */
  extra: Vector[]
  usage: ModelUsage | null
}

export interface BoardVectorOptions extends EmbedOptions {
  /** Boxes too, by name. */
  clusters?: boolean
  /** Texts to embed in the same call, such as a search query. */
  extraTexts?: readonly string[]
}

/** Every node's vector (and every box's, if asked), in one embedder call for whatever the cache lacks. */
export async function boardVectors(snapshot: BoardSnapshot, embedder: Embedder, options: BoardVectorOptions = {}): Promise<BoardVectors> {
  const boxes = options.clusters ? snapshot.clusters : []
  const extra = options.extraTexts ?? []
  const texts = [...snapshot.nodes.map(nodeText), ...boxes.map(clusterText), ...extra]
  const { vectors, usage } = await embedTexts(embedder, texts, options)
  const n = snapshot.nodes.length
  const b = boxes.length
  return {
    nodes: new Map(snapshot.nodes.map((node, i) => [node.id, vectors[i]])),
    clusters: new Map(boxes.map((c, i) => [c.id, vectors[n + i]])),
    extra: vectors.slice(n + b),
    usage,
  }
}
