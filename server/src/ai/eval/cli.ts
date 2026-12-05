// npm run eval [set.json ...] [--files <dir>] [--model provider:model ...] [--effort level] [--max-cost usd]
// Runs the given sets, or every set in evals/sets/ and evals/assistant/, and prints a table per set. The fake model runs unless --model names
// real ones. Exits 1 when any case fails a hard check, so CI can run it.
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatDemoResult, isDemoSetFile, loadDemoSet, runDemoSet, type DemoSet } from './demoSet'
import type { EvalSet } from './evalSet'
import { formatFactCheckResult, isFactCheckSetFile, loadFactCheckSet, runFactCheckSet, type FactCheckSet } from './factCheckSet'
import { formatFindResult, isFindSetFile, loadFindSet, runFindSet } from './findSet'
import { formatFlowResult, isFlowSetFile, loadFlowSet, runFlowSet, type FlowSet } from './flowSet'
import { formatFriendResult, isFriendSetFile, loadFriendSet, runFriendSet, type FriendSet } from './friendSet'
import { formatRouteResult, isRouteSetFile, loadRouteSet, runRouteSet } from './routeSet'
import { parseEvalArgs } from './options'
import { formatSearchResult, isSearchSetFile, loadSearchSet, runSearchSet } from './searchSet'
import { filesSet, formatComparison, formatResult, loadEvalSet, runEvalSet, type ModelTally } from './run'

const SETS_DIR = fileURLToPath(new URL('../../../../evals/sets/', import.meta.url))
/** The chat window's routing sets (U11). */
const ASSISTANT_DIR = fileURLToPath(new URL('../../../../evals/assistant/', import.meta.url))
const ENV_FILE = fileURLToPath(new URL('../../../.env', import.meta.url))

type Loaded = { kind: 'jobs'; set: EvalSet } | { kind: 'friend'; set: FriendSet } | { kind: 'flow'; set: FlowSet } | { kind: 'factcheck'; set: FactCheckSet } | { kind: 'demo'; set: DemoSet }

async function main(args: string[]) {
  // A real model's key lives in server/.env.
  try {
    process.loadEnvFile(ENV_FILE)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const options = parseEvalArgs(args, process.env)
  // Search sets (U13) need no model and no network (the web is a stand-in), so they run on their own.
  if (options.sets.length && options.sets.every(isSearchSetFile)) return runSearchSets(options.sets)
  if (options.sets.some(isSearchSetFile)) throw new Error('Run search sets on their own, e.g. npm run eval -- ../evals/search/messy.json')
  const files =
    options.sets.length || options.filesDir
      ? options.sets
      : [SETS_DIR, ASSISTANT_DIR].flatMap((dir) =>
          readdirSync(dir)
            .filter((f) => f.endsWith('.json'))
            .sort()
            .map((f) => path.join(dir, f)),
        )

  let failed = 0
  // Find sets need no model: they score search and pointing against fixed boards, so they run once.
  for (const file of files.filter(isFindSetFile)) {
    const result = runFindSet(loadFindSet(file))
    console.log(`${formatFindResult(result)}\n`)
    if (!result.pass) failed++
  }
  // So do routing sets: the assistant routes by rules (U11).
  for (const file of files.filter(isRouteSetFile)) {
    const result = runRouteSet(loadRouteSet(file))
    console.log(`${formatRouteResult(result)}\n`)
    if (!result.pass) failed++
  }

  // Everything is loaded before the first model call, so a bad set file costs nothing.
  const loaded: Loaded[] = files
    .filter((f) => !isFindSetFile(f) && !isRouteSetFile(f))
    .map((f): Loaded =>
      isDemoSetFile(f)
        ? { kind: 'demo', set: loadDemoSet(f) }
        : isFriendSetFile(f)
          ? { kind: 'friend', set: loadFriendSet(f) }
          : isFlowSetFile(f)
            ? { kind: 'flow', set: loadFlowSet(f) }
            : isFactCheckSetFile(f)
              ? { kind: 'factcheck', set: loadFactCheckSet(f) }
              : { kind: 'jobs', set: loadEvalSet(f) },
    )
  if (options.filesDir) loaded.push({ kind: 'jobs', set: filesSet(options.filesDir) })
  // The fake model can't read the file or answer about it, so a demo set on it would only report misses.
  if (!options.budget && loaded.some((l) => l.kind === 'demo')) {
    throw new Error('Demo sets need a real model, e.g. npm run eval -- ../evals/demo/calvin.json --model anthropic:claude-haiku-5-5')
  }

  if (options.banner) console.log(`${options.banner}\n`)
  const stop = () => options.budget?.reached ?? false
  const tallies: ModelTally[] = []
  for (const model of options.models) {
    if (stop()) break
    const tally: ModelTally = { model: model.model, passed: 0, ran: 0, costUsd: 0, jobCases: [] }
    tallies.push(tally)
    const record = (cases: { pass: boolean; costUsd: number }[]) => {
      const bad = cases.filter((c) => !c.pass).length
      failed += bad
      tally.ran += cases.length
      tally.passed += cases.length - bad
      tally.costUsd += cases.reduce((sum, c) => sum + c.costUsd, 0)
    }
    for (const entry of loaded) {
      if (stop()) break
      if (entry.kind === 'friend') {
        // Friend sets run whole conversations: goal, questions, starter map.
        const result = await runFriendSet(entry.set, model, { stop })
        console.log(`${formatFriendResult(result)}\n`)
        record(result.cases)
      } else if (entry.kind === 'flow') {
        // Flow C sets run scripted conversations and check each turn's actions and proposal.
        const result = await runFlowSet(entry.set, model, { stop })
        console.log(`${formatFlowResult(result)}\n`)
        record(result.cases)
      } else if (entry.kind === 'demo') {
        // Demo sets (U11, U14) script a chat-window session on a PDF, fact-checked on the server's check model.
        const result = await runDemoSet(entry.set, model, options.checkerFor(model), { stop })
        console.log(`${formatDemoResult(result)}\n`)
        record(result.turns)
        // A check that costs too much fails the set even when every turn passed.
        if (result.turns.every((t) => t.pass) && !result.skipped && !result.pass) failed++
      } else if (entry.kind === 'factcheck') {
        // Fact-check sets (U14) run the check alone, on the model named: the cheap one the server uses for it.
        const result = await runFactCheckSet(entry.set, model, { stop })
        console.log(`${formatFactCheckResult(result)}\n`)
        record(result.cases)
      } else {
        const result = await runEvalSet(entry.set, model, { stop })
        console.log(`${formatResult(result)}\n`)
        record(result.cases)
        tally.jobCases.push(...result.cases)
      }
    }
  }

  if (tallies.length > 1) console.log(`${formatComparison(tallies)}\n`)
  const budget = options.budget
  if (budget) {
    if (budget.unpriced) console.log(`Stopped: no price is known for ${budget.unpriced}, so the run couldn't keep to its cost cap.`)
    else if (budget.reached) console.log(`Stopped at the $${budget.maxUsd.toFixed(2)} cost cap, so the rest of the run was left out. Raise it with --max-cost.`)
    console.log(`Spent $${budget.spentUsd.toFixed(4)} of $${budget.maxUsd.toFixed(2)}.`)
  }
  process.exitCode = failed ? 1 : 0
}

async function runSearchSets(files: string[]) {
  let failed = 0
  for (const file of files) {
    const result = await runSearchSet(loadSearchSet(file))
    console.log(`${formatSearchResult(result)}\n`)
    if (!result.pass) failed++
  }
  process.exitCode = failed ? 1 : 0
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 2
})
