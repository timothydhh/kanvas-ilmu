import { z } from 'zod'

/** One case: a job request without `boardId` and `baseVersion` (the runner fills them), and what to check. */
export const EvalCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'use lowercase letters, digits and dashes'),
  note: z.string().optional(),
  /** `empty` or `sample` (src/shared/fixtures/sampleBoard.ts). */
  board: z.enum(['empty', 'sample']).default('empty'),
  /** A file uploaded before the job, relative to the set file. The request reads it as file id `eval-file`. */
  file: z.string().min(1).optional(),
  request: z.record(z.string(), z.unknown()),
  expect: z
    .strictObject({
      /** Inclusive range for the number of new nodes. */
      nodes: z.tuple([z.number().int().min(0), z.number().int().min(0)]).optional(),
      /** Highest share of new nodes whose title repeats another node, 0 to 1. Default 0. */
      maxDuplicateRate: z.number().min(0).max(1).default(0),
      /** Inclusive range for the number of discrepancy check notes (LX27). */
      checks: z.tuple([z.number().int().min(0), z.number().int().min(0)]).optional(),
      /** Text from the alternative to a planted error: no new concept node may say it, because the map keeps the material's version (LX27). */
      notReplacedBy: z.string().trim().min(1).optional(),
    })
    .default({ maxDuplicateRate: 0 }),
})

export const EvalSetSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string().optional(),
  cases: z.array(EvalCaseSchema).min(1),
})

export type EvalCase = z.infer<typeof EvalCaseSchema>
export type EvalSet = z.infer<typeof EvalSetSchema>
