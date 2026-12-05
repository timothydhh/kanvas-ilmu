import type { AiCitation, FactCheck, FactCheckVerdict } from '../../../../src/shared/ai'
import type { AiMessage, MessageAction, StoredCheck, StoredSources } from '../ports'

/** An answer's sources and fact-check, kept in `messages.actions` (C-4, #205) so a reloaded chat shows its chips and badge (U14). */

/** What a reloaded chat shows under an answer, as `AssistantMessage` carries it. */
export interface KeptAnswer {
  sources?: AiCitation[]
  check?: { verdict: FactCheckVerdict; note?: string }
}

/** The actions that keep an answer's sources (an empty list too: it reads "General knowledge") and its check. */
export function answerActions(sources: readonly AiCitation[] | undefined, check: FactCheck | undefined): MessageAction[] {
  const kept: MessageAction[] = []
  if (sources) kept.push({ kind: 'sources', sources: [...sources] })
  if (check) kept.push({ kind: 'fact_check', verdict: check.verdict, ...(check.note ? { note: check.note } : {}) })
  return kept
}

/** What `answerActions` kept, read back from a stored message. */
export function keptAnswer(m: AiMessage): KeptAnswer {
  const sources = m.actions.find((a): a is StoredSources => a.kind === 'sources')
  const check = m.actions.find((a): a is StoredCheck => a.kind === 'fact_check')
  return {
    ...(sources ? { sources: sources.sources } : {}),
    ...(check ? { check: { verdict: check.verdict, ...(check.note ? { note: check.note } : {}) } } : {}),
  }
}
