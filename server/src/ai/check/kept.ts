import type { AiCitation, FactCheck, FactCheckVerdict } from '../../../../src/shared/ai'
import type { AiMessage, MessageAction } from '../ports'

/**
 * An answer's sources and fact-check, kept in `messages.actions` so a reloaded chat shows its chips and badge (U14).
 * Handoff #205 asks for these two kinds in `MessageAction` (C-4); until it lands they are typed here.
 */
export type StoredSources = { kind: 'sources'; sources: AiCitation[] }
export type StoredCheck = { kind: 'fact_check'; verdict: FactCheckVerdict; note?: string }
type KeptAction = MessageAction | StoredSources | StoredCheck

/** What a reloaded chat shows under an answer, as `AssistantMessage` carries it. */
export interface KeptAnswer {
  sources?: AiCitation[]
  check?: { verdict: FactCheckVerdict; note?: string }
}

/** The actions that keep an answer's sources (an empty list too: it reads "General knowledge") and its check. */
export function answerActions(sources: readonly AiCitation[] | undefined, check: FactCheck | undefined): MessageAction[] {
  const kept: KeptAction[] = []
  if (sources) kept.push({ kind: 'sources', sources: [...sources] })
  if (check) kept.push({ kind: 'fact_check', verdict: check.verdict, ...(check.note ? { note: check.note } : {}) })
  // messages.actions is jsonb and stores any kind as it is; this cast goes once #205 adds the two kinds to MessageAction.
  return kept as MessageAction[]
}

/** What `answerActions` kept, read back from a stored message. */
export function keptAnswer(m: AiMessage): KeptAnswer {
  const actions: readonly KeptAction[] = m.actions
  const sources = actions.find((a): a is StoredSources => a.kind === 'sources')
  const check = actions.find((a): a is StoredCheck => a.kind === 'fact_check')
  return {
    ...(sources ? { sources: sources.sources } : {}),
    ...(check ? { check: { verdict: check.verdict, ...(check.note ? { note: check.note } : {}) } } : {}),
  }
}
