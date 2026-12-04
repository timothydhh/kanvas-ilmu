import { z } from 'zod'
import { MAX_ASSISTANT_MESSAGE, type AiJobOutcome, type AiJobRequest, type AssistantRequest } from '../../../src/shared/ai'
import { LIMITS } from '../../../src/shared/ops'

const id = z.string().min(1).max(LIMITS.maxIdLength)

/** Longest question the term menu's "Ask a question" takes (LX10). */
export const MAX_TERM_QUESTION = 2_000

// Postgres rejects NUL in text and jsonb, and text copied out of a PDF can carry one, so it is dropped here.
const noNul = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v), schema)

const input = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: noNul(z.string().trim().min(1).max(100_000)) }),
  z.strictObject({ kind: z.literal('file'), fileId: id }),
  z.strictObject({ kind: z.literal('url'), url: z.url().max(LIMITS.maxUrlLength) }),
  z.strictObject({ kind: z.literal('topic'), topic: noNul(z.string().trim().min(1).max(500)) }),
])

const base = {
  boardId: id,
  baseVersion: z.number().int().min(0),
  model: z
    .strictObject({ provider: z.enum(['anthropic', 'openai', 'gemini', 'openrouter', 'ollama']), model: noNul(z.string().min(1).max(100)) })
    .optional(),
}

/** C-3 `AiJobRequest`, checked at the edge. Unknown keys are rejected, as everywhere else. */
export const AiJobRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('generate_map'),
    input,
    anchor: z.strictObject({ x: z.number(), y: z.number() }).optional(),
    targetClusterId: id.optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('expand_node'),
    nodeId: id,
    mode: z.enum(['deeper', 'example', 'analogy']),
    // Text highlighted in the node's brief, so the node content limit is the natural cap.
    // Blank means nothing is selected, so a client that always sends the field still works.
    selection: noNul(z.string().trim().max(LIMITS.maxContentLength)).optional(),
  }),
  z.strictObject({ ...base, kind: z.literal('import_markdown'), markdown: noNul(z.string().min(1).max(200_000)) }),
  z.strictObject({
    ...base,
    kind: z.literal('chat'),
    conversationId: id.nullable(),
    message: noNul(z.string().trim().min(1).max(10_000)),
    selection: z.strictObject({ nodeIds: z.array(id).max(500), clusterIds: z.array(id).max(500) }).optional(),
    attachments: z.array(z.strictObject({ fileId: id })).max(20).optional(),
  }),
  z
    .strictObject({
      ...base,
      kind: z.literal('explain_term'),
      nodeId: id,
      // Selected in the node's brief, like expand's `selection`, but here the selection is the whole point.
      term: noNul(z.string().trim().min(1).max(LIMITS.maxContentLength)),
      action: z.enum(['explain', 'more', 'compare', 'related', 'ask']),
      // Blank counts as not given, so a client that always sends both fields still works.
      compareWith: noNul(z.string().trim().max(LIMITS.maxTitleLength)).optional(),
      question: noNul(z.string().trim().max(MAX_TERM_QUESTION)).optional(),
    })
    .superRefine((r, ctx) => {
      for (const [field, action] of [['compareWith', 'compare'], ['question', 'ask']] as const) {
        const given = !!r[field]
        if (r.action === action && !given) ctx.addIssue({ code: 'custom', path: [field], message: `Required for ${action}` })
        if (r.action !== action && given) ctx.addIssue({ code: 'custom', path: [field], message: `Only for ${action}` })
      }
    }),
])

/** C-3 `AssistantRequest` (U11), checked at the edge like a job request. */
export const AssistantRequestSchema = z.strictObject({
  ...base,
  message: noNul(z.string().trim().min(1).max(MAX_ASSISTANT_MESSAGE)),
  fileIds: z.array(id).max(20).optional(),
  selection: z.strictObject({ nodeIds: z.array(id).max(500), clusterIds: z.array(id).max(500) }).optional(),
  conversationId: id.nullable().optional(),
})

const count = z.number().int().min(0).max(LIMITS.maxNodesPerBoard)

/** C-3 `AiJobOutcome`. Same rules as the mock API: whole counts, and no more accepted than proposed. */
export const AiJobOutcomeSchema = z
  .strictObject({
    decision: z.enum(['accepted_all', 'accepted_partial', 'rejected']),
    proposedNodes: count,
    acceptedNodes: count,
    editedNodes: count.optional(),
  })
  .refine((o) => o.acceptedNodes <= o.proposedNodes, { message: 'acceptedNodes is more than proposedNodes', path: ['acceptedNodes'] })
  .refine((o) => o.editedNodes === undefined || o.editedNodes <= o.acceptedNodes, { message: 'editedNodes is more than acceptedNodes', path: ['editedNodes'] })

// Fails to compile when C-3 and these schemas drift apart, e.g. when a new job kind lands in ai.ts.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Assert<T extends true> = T
export type SchemaMatchesC3 = Assert<Same<z.infer<typeof AiJobRequestSchema>, AiJobRequest>>
export type OutcomeMatchesC3 = Assert<Same<z.infer<typeof AiJobOutcomeSchema>, AiJobOutcome>>
export type AssistantMatchesC3 = Assert<Same<z.infer<typeof AssistantRequestSchema>, AssistantRequest>>

/** One line per problem, e.g. "input.topic: Too small". */
export function describeIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
}
