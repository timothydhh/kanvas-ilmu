import type { SourceRef } from '../shared/types'

/** A node, reduced to what box-source gathering needs. */
type NodeSources = { clusterId: string; sources?: SourceRef[] }

/**
 * The combined sources of every node in one box (U12). Right-clicking a box →
 * "Sources" shows where all its nodes' content came from, in board order.
 */
export function boxSources(nodes: readonly NodeSources[], boxId: string): SourceRef[] {
  return nodes.filter((n) => n.clusterId === boxId).flatMap((n) => n.sources ?? [])
}
