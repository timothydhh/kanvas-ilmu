// npm run eval [set.json ...]: runs the given eval sets, or every set in evals/sets/, and prints a table per set.
// Exits 1 when any case fails a hard check, so CI can run it.
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FakeModelAdapter } from '../fakeModel'
import { formatFindResult, isFindSetFile, loadFindSet, runFindSet } from './findSet'
import { formatFlowResult, isFlowSetFile, loadFlowSet, runFlowSet } from './flowSet'
import { formatFriendResult, isFriendSetFile, loadFriendSet, runFriendSet } from './friendSet'
import { formatResult, loadEvalSet, runEvalSet } from './run'

const SETS_DIR = fileURLToPath(new URL('../../../../evals/sets/', import.meta.url))

async function main(args: string[]) {
  const files = args.length
    ? args.map((f) => path.resolve(f))
    : readdirSync(SETS_DIR)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => path.join(SETS_DIR, f))

  // Only the fake model exists so far. C1.1 adds real providers and C1.10 picks one with these sets.
  const model = new FakeModelAdapter()
  let failed = 0
  for (const file of files) {
    // Find sets need no model: they score search and pointing against fixed boards.
    if (isFindSetFile(file)) {
      const result = runFindSet(loadFindSet(file))
      console.log(`${formatFindResult(result)}\n`)
      if (!result.pass) failed++
      continue
    }
    // Friend sets run whole conversations: goal, questions, starter map.
    if (isFriendSetFile(file)) {
      const result = await runFriendSet(loadFriendSet(file), model)
      console.log(`${formatFriendResult(result)}\n`)
      failed += result.cases.filter((c) => !c.pass).length
      continue
    }
    // Flow C sets run scripted conversations and check each turn's actions and proposal.
    if (isFlowSetFile(file)) {
      const result = await runFlowSet(loadFlowSet(file), model)
      console.log(`${formatFlowResult(result)}\n`)
      failed += result.cases.filter((c) => !c.pass).length
      continue
    }
    const result = await runEvalSet(loadEvalSet(file), model)
    console.log(`${formatResult(result)}\n`)
    failed += result.cases.filter((c) => !c.pass).length
  }
  process.exitCode = failed ? 1 : 0
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 2
})
