import type { Id, SourceRef } from '../../../../src/shared/types'
import { clip } from '../draft'
import { sourcesOf, type Grounding } from '../ground'
import { MAX_CHECKS, type Check, type CheckCase } from './boxes'

/** The custom label on the edge from a check note to the node it is about. */
export const CHECK_LABEL = 'check'

const CASES: Record<CheckCase, { name: string; takeaway: string }> = {
  likely_error: { name: 'possible error in the material', takeaway: 'The material may have a mistake here. Check it before you rely on it.' },
  interpretation: { name: 'different interpretation', takeaway: 'Sources explain this differently. The note shows both views.' },
  missing_context: { name: 'missing context', takeaway: 'This may depend on context the material leaves out. The note asks you about it.' },
}

/** A check as a note node, ready to place. */
export interface CheckNote {
  id: Id
  /** The node the check is about: new in this proposal, or a card already on the board. */
  target: Id
  title: string
  data: { takeaway: string; content: string; sources?: SourceRef[] }
}

export interface CheckNotesOptions {
  newId: (prefix: string) => Id
  /** The map came from a file: each note points at the page the material says it on. */
  grounding?: Grounding
  /** Takes room for one more node in the proposal; false when it is full. */
  room: () => boolean
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * LX27: turns the model's discrepancy checks into note nodes, at most MAX_CHECKS per map and one per node.
 * The node keeps the material's version; the note says what the material says and the alternative, and for
 * missing context it asks instead of asserting. The student decides, like any other proposal.
 */
export class CheckNotes {
  private readonly titles: string[] = []
  private readonly targets = new Set<Id>()
  private readonly dropped = { unlinked: 0, repeats: 0, overLimit: 0, noRoom: 0 }

  constructor(private readonly o: CheckNotesOptions) {}

  /** `about` gives the node a model key became and its title, or undefined when the key names no node so far. */
  take(checks: readonly Check[], about: (key: string) => { id: Id; title: string } | undefined): CheckNote[] {
    const notes: CheckNote[] = []
    for (const check of checks) {
      const node = about(check.node)
      if (!node) this.dropped.unlinked++
      else if (this.targets.has(node.id)) this.dropped.repeats++
      else if (this.titles.length >= MAX_CHECKS) this.dropped.overLimit++
      else if (!this.o.room()) this.dropped.noRoom++
      else {
        this.targets.add(node.id)
        this.titles.push(node.title)
        notes.push({ id: this.o.newId('n'), target: node.id, title: clip(`Check: ${node.title}`), data: this.dataOf(check) })
      }
    }
    return notes
  }

  /** One line saying what was found, then one per kind of check left out. */
  finish(): string[] {
    const warnings: string[] = []
    const found = this.titles.length
    const keeps = "The map keeps the material's version."
    if (found === 1) warnings.push(`Found a point where the material may be wrong or disputed: see the note "Check: ${this.titles[0]}". ${keeps}`)
    if (found > 1) warnings.push(`Found ${found} points where the material may be wrong or disputed: see the "Check" notes. ${keeps}`)
    const { unlinked, repeats, overLimit, noRoom } = this.dropped
    if (unlinked) warnings.push(`Left out ${plural(unlinked, 'check', 'checks')} that pointed at no node.`)
    if (repeats) warnings.push(`Left out ${plural(repeats, 'check', 'checks')} on a node that already has one.`)
    if (overLimit) warnings.push(`Left out ${plural(overLimit, 'check', 'checks')} past the ${MAX_CHECKS}-check limit.`)
    if (noRoom) warnings.push(`Left out ${plural(noRoom, 'check', 'checks')}: the proposal has no room for more nodes.`)
    return warnings
  }

  private dataOf(check: Check): CheckNote['data'] {
    const asks = check.case === 'missing_context'
    const lines = [
      `The material says: ${check.says}`,
      asks ? `Question: ${check.alternative}` : `Another view: ${check.alternative}`,
      ...(check.reference ? [`Reference: ${check.reference}`] : []),
      `Case: ${CASES[check.case].name}.`,
      asks ? "Your map keeps the material's version. Check this with your lecturer or the rest of your material." : "Your map keeps the material's version. Change the card only if you agree after checking.",
    ]
    return {
      takeaway: CASES[check.case].takeaway,
      content: lines.join('\n'),
      // A page the model wasn't shown falls back to the whole file, as for nodes.
      ...(this.o.grounding ? { sources: sourcesOf(this.o.grounding, check.page === undefined ? undefined : [check.page]) } : {}),
    }
  }
}
