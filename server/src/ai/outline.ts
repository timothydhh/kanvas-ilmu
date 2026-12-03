import { createHash } from 'node:crypto'
import { MapDraftSchema, type MapDraft } from './draft'
import { EXTRACTOR_VERSION } from './extract'
import { MATERIAL_MAX_CHARS } from './extract/material'
import type { ModelAdapter, ModelUsage } from './model'
import type { OutlineCachePort, OutlineKey } from './ports'
import { OUTLINE_PROMPT_VERSION, outlineMessages, outlineSystem, type OutlineMaterial } from './prompts'

type LogError = (message: string, err: unknown) => void

/** SHA-256 of a file's bytes in hex: the outline cache key, also kept on the job record. */
export function fileHashOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Besides the bytes, what the model sees depends on the prompt, the extractor and the material budget,
 * so all three are in the key: changing any of them misses instead of serving an outline made the old way.
 */
export function outlineCacheKey(fileHash: string, model: string): OutlineKey {
  return { fileHash, promptVersion: `${OUTLINE_PROMPT_VERSION}+${EXTRACTOR_VERSION}+${MATERIAL_MAX_CHARS}`, model }
}

export interface OutlineOptions {
  model: ModelAdapter
  cache: OutlineCachePort
  /** Set for file inputs only. Other outlines are never cached. */
  fileHash?: string
  signal?: AbortSignal
  logError?: LogError
}

export interface Outline {
  /** Schema-valid, not yet cleaned or placed: placement depends on the board, so it is never cached. */
  draft: MapDraft
  usage: ModelUsage
  /** Served from the outline cache, with no model call. */
  cached: boolean
}

/** The outline for a map, from the cache when the same file was outlined the same way before (C1.9). */
export async function outlineDraft(material: OutlineMaterial, o: OutlineOptions): Promise<Outline> {
  const logError = o.logError ?? ((m, e) => console.error(m, e))
  const key = o.fileHash ? outlineCacheKey(o.fileHash, o.model.model) : null
  if (key) {
    const draft = await readCache(o.cache, key, logError)
    if (draft) return { draft, usage: { model: key.model, tokensIn: 0, tokensOut: 0, costUsd: 0 }, cached: true }
  }
  const res = await o.model.generate({ task: 'outline', system: outlineSystem(material), messages: outlineMessages(material), schema: MapDraftSchema, signal: o.signal })
  // A failed write costs the next job a model call; it must not cost this job its proposal.
  if (key) await o.cache.put(key, res.output).catch((err: unknown) => logError('outline cache write failed', err))
  return { draft: res.output, usage: res.usage, cached: false }
}

/** A cache that is down or holds a bad entry is a miss, never a failed job. */
async function readCache(cache: OutlineCachePort, key: OutlineKey, logError: LogError): Promise<MapDraft | null> {
  let stored: Record<string, unknown> | null
  try {
    stored = await cache.get(key)
  } catch (err) {
    logError('outline cache read failed', err)
    return null
  }
  if (!stored) return null
  // Loose JSON, possibly written by older code.
  const parsed = MapDraftSchema.safeParse(stored)
  if (parsed.success) return parsed.data
  logError('outline cache entry does not match the schema', parsed.error)
  return null
}
