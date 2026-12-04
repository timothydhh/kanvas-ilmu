import type { AiJobRequest, AiStreamEvent } from '../../ai'
import type { BoardSnapshot } from '../../types'
import { expandNodeExample } from './expandNode'
import { expandNodeSelection } from './expandSelection'
import { explainTermCompare, explainTermExplain, explainTermRelated } from './explainTerm'
import { friendClarify, friendStarterMap } from './friendChat'
import { generateMapTopic } from './generateMap'

/** A C-3 stream as the server sends it, with the board and request it answers. */
export interface AiStreamRecording {
  name: string
  /** The board at `request.baseVersion`. */
  board: BoardSnapshot
  request: AiJobRequest
  events: AiStreamEvent[]
}

export { expandNodeExample, expandNodeSelection, explainTermCompare, explainTermExplain, explainTermRelated, friendClarify, friendStarterMap, generateMapTopic }

export const aiRecordings: AiStreamRecording[] = [generateMapTopic, expandNodeExample, expandNodeSelection, friendClarify, friendStarterMap, explainTermExplain, explainTermCompare, explainTermRelated]

/** The wire format: one JSON event per line (`application/x-ndjson`). */
export const toNdjson = (events: readonly AiStreamEvent[]): string => events.map((e) => `${JSON.stringify(e)}\n`).join('')
