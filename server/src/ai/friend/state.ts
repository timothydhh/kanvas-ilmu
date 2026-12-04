import { z } from 'zod'
import type { BoardSnapshot, Id } from '../../../../src/shared/types'
import type { AiMessage, StoredFriendState } from '../ports'
import { normalizeText } from './search'

/**
 * Friend's state between turns (Study Friend FR9, FR10), kept with the message it belongs to as a
 * `friend_state` entry in `messages.actions`, so no table of its own is needed. It is read back with
 * a schema, since a stored row can outlive the code that wrote it.
 */

export const QuizStateSchema = z.object({
  kind: z.literal('quiz'),
  /** The nodes the quiz covers, in path order. */
  scope: z.array(z.string()),
  /** The node each question so far was about, this one last; null for a question about no node on the board. */
  asked: z.array(z.string().nullable()),
  /** Answers graded so far, and how many of them were right. */
  graded: z.number().int().min(0),
  right: z.number().int().min(0),
  /** The question waiting for its answer. */
  nodeId: z.string().nullable(),
  q: z.string(),
  options: z.array(z.string()).min(2),
  answer: z.number().int().min(0),
})
export type QuizState = z.infer<typeof QuizStateSchema>

/** A map of an attached file, waiting for the user to say how it merges with the starter map. */
const UploadStateSchema = z.object({ kind: z.literal('upload'), fileId: z.string(), name: z.string() })
/** The merge choice for that file was acted on. */
const MergedStateSchema = z.object({ kind: z.literal('merged'), fileId: z.string() })

const FriendStateSchema = z.discriminatedUnion('kind', [QuizStateSchema, UploadStateSchema, MergedStateSchema])
export type FriendState = z.infer<typeof FriendStateSchema>
export type UploadState = z.infer<typeof UploadStateSchema>

export const stored = (state: FriendState): StoredFriendState => ({ kind: 'friend_state', state })

/** The message's state, or null when it has none or it no longer parses. */
export function stateOf(m: AiMessage): FriendState | null {
  for (const a of m.actions) {
    if (a.kind !== 'friend_state') continue
    const parsed = FriendStateSchema.safeParse(a.state)
    if (parsed.success) return parsed.data
  }
  return null
}

function lastFriendMessage(history: readonly AiMessage[]): AiMessage | undefined {
  for (let i = history.length - 1; i >= 0; i--) if (history[i].role === 'friend') return history[i]
  return undefined
}

/** The quiz question in Friend's last message. Anything said in between ends the quiz, so only the last one counts. */
export function pendingQuiz(history: readonly AiMessage[]): QuizState | null {
  const last = lastFriendMessage(history)
  const state = last ? stateOf(last) : null
  return state?.kind === 'quiz' ? state : null
}

/** How many of Friend's latest messages an upload stays open for a merge choice. */
export const UPLOAD_OPEN_FOR = 3

/** The latest file map still waiting for a merge choice, and the message that offered it. */
export function pendingUpload(history: readonly AiMessage[]): { upload: UploadState; message: AiMessage } | null {
  let seen = 0
  for (let i = history.length - 1; i >= 0 && seen < UPLOAD_OPEN_FOR; i--) {
    const m = history[i]
    if (m.role !== 'friend') continue
    seen++
    const state = stateOf(m)
    if (state?.kind === 'merged') return null
    if (state?.kind === 'upload') return { upload: state, message: m }
  }
  return null
}

/** How many of Friend's latest messages "it" or "this" can still refer back to. */
const POINTER_REACH = 3

/**
 * The node Friend pointed at most recently, for "explain it" or "open it": a camera move, an opened brief or a
 * quiz question, from its last few messages. Null when there is none or the node has gone from the board.
 */
export function lastPointedNode(history: readonly AiMessage[], snapshot: BoardSnapshot): Id | null {
  const onBoard = new Set(snapshot.nodes.map((n) => n.id))
  let seen = 0
  for (let i = history.length - 1; i >= 0 && seen < POINTER_REACH; i--) {
    const m = history[i]
    if (m.role !== 'friend') continue
    seen++
    for (const a of [...m.actions].reverse()) {
      const id =
        a.kind === 'focus' && 'nodeId' in a.target
          ? a.target.nodeId
          : a.kind === 'open_brief' || a.kind === 'set_mastery'
            ? a.nodeId
            : a.kind === 'friend_state' && a.state.kind === 'quiz' && typeof a.state.nodeId === 'string'
              ? a.state.nodeId
              : null
      if (id && onBoard.has(id)) return id
    }
  }
  return null
}

/** Folded so a tap reads the same as typing the label: case, accents, spacing and end punctuation don't count. */
export const chipText = (text: string) =>
  normalizeText(text)
    .replace(/[\s.!?…]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The id of the chip under `m` whose label the message repeats, which is how a tap arrives; else null. */
export function tappedChip(m: AiMessage | undefined, message: string): string | null {
  if (!m) return null
  const said = chipText(message)
  for (const a of m.actions) {
    if (a.kind !== 'choices') continue
    const hit = a.options.find((o) => chipText(o.label) === said)
    if (hit) return hit.id
  }
  return null
}
