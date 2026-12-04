import { createHash } from 'node:crypto'
import { EXTRACTOR_VERSION } from './extract'
import { MATERIAL_MAX_CHARS } from './extract/material'
import type { OutlineCachePort, OutlineKey } from './ports'
import { OUTLINE_PROMPT_VERSION } from './prompts'
import { BoxMapSchema, type BoxMap } from './stream/boxes'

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

/** Writes a usable outline. A failed write costs the next job a model call; it must not cost this job its proposal. */
export async function storeOutline(cache: OutlineCachePort, key: OutlineKey, outline: BoxMap, logError: LogError): Promise<void> {
  await cache.put(key, outline).catch((err: unknown) => logError('outline cache write failed', err))
}

/** A cache that is down or holds a bad entry is a miss, never a failed job. */
export async function readCachedOutline(cache: OutlineCachePort, key: OutlineKey, logError: LogError): Promise<BoxMap | null> {
  let stored: Record<string, unknown> | null
  try {
    stored = await cache.get(key)
  } catch (err) {
    logError('outline cache read failed', err)
    return null
  }
  if (!stored) return null
  // Loose JSON, possibly written by older code.
  const parsed = BoxMapSchema.safeParse(stored)
  if (parsed.success) return parsed.data
  logError('outline cache entry does not match the schema', parsed.error)
  return null
}
