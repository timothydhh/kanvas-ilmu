import { describe, expect, it } from 'vitest'
import type { AssistantRequest } from '../../../../src/shared/ai'
import type { BoardSnapshot, GraphNode } from '../../../../src/shared/types'
import { CHAT_MESSAGE_LIMIT, isOutline, questionTerm, routeMessage } from './route'

const node = (id: string, title: string): GraphNode => ({ id, clusterId: null, kind: 'concept', title, x: 0, y: 0 })
const empty: BoardSnapshot = { clusters: [], nodes: [], edges: [] }
const board: BoardSnapshot = { ...empty, nodes: [node('n1', 'Calvin cycle'), node('n2', 'Light reactions')] }
const base = { boardId: 'b1', baseVersion: 2 }
const route = (req: Partial<AssistantRequest>, snapshot = board, conversationId: string | null = 'conv-1') => routeMessage({ ...base, message: 'hi', ...req }, snapshot, conversationId)
const one = (id = 'n1') => ({ selection: { nodeIds: [id], clusterIds: [] } })

describe('routeMessage', () => {
  it('maps an attached file on an empty board, and sends one on a full board to Friend', () => {
    expect(route({ message: 'make me a map', fileIds: ['f1', 'f2'] }, empty)).toEqual({ rule: 'file_on_empty_board', request: { ...base, kind: 'generate_map', input: { kind: 'file', fileId: 'f1' } } })
    expect(route({ message: 'make me a map', fileIds: ['f1'] })).toMatchObject({ rule: 'chat', request: { kind: 'chat', attachments: [{ fileId: 'f1' }] } })
  })

  it('expands the one selected node, picking the mode from the words', () => {
    expect(route({ message: 'Expand this', ...one() }).request).toEqual({ ...base, kind: 'expand_node', nodeId: 'n1', mode: 'deeper' })
    expect(route({ message: 'tell me more about it', ...one() }).request).toMatchObject({ kind: 'expand_node', mode: 'deeper' })
    expect(route({ message: 'give me an example', ...one() }).request).toMatchObject({ kind: 'expand_node', mode: 'example' })
    expect(route({ message: 'explain it with an analogy', ...one() }).request).toMatchObject({ kind: 'expand_node', mode: 'analogy' })
    expect(route({ message: 'jabarkan lebih detail', ...one() }).request).toMatchObject({ kind: 'expand_node', mode: 'deeper' })
    expect(route({ message: 'kasih contohnya dong', ...one() }).request).toMatchObject({ kind: 'expand_node', mode: 'example' })
    expect(route({ message: 'more on this, as an analogy', ...one() }).request).toMatchObject({ kind: 'expand_node', mode: 'analogy' })
    // Nothing or two nodes selected: Friend decides.
    expect(route({ message: 'expand this' }).rule).toBe('chat')
    expect(route({ message: 'expand these', selection: { nodeIds: ['n1', 'n2'], clusterIds: [] } }).rule).toBe('chat')
  })

  it('explains the selected node, or a node titled what the question asks about', () => {
    expect(route({ message: 'What is the Calvin cycle?', ...one() }).request).toEqual({ ...base, kind: 'explain_term', nodeId: 'n1', term: 'the Calvin cycle', action: 'explain' })
    expect(route({ message: 'explain this', ...one('n2') }).request).toMatchObject({ kind: 'explain_term', nodeId: 'n2', term: 'Light reactions' })
    expect(route({ message: 'what is the calvin cycle' }).request).toMatchObject({ kind: 'explain_term', nodeId: 'n1', term: 'the calvin cycle' })
    expect(route({ message: 'jelaskan ini', ...one() }).request).toMatchObject({ kind: 'explain_term', nodeId: 'n1', term: 'Calvin cycle' })
    expect(route({ message: 'explain it more', ...one() }).request).toMatchObject({ kind: 'explain_term', term: 'Calvin cycle' })
    // "What's next?" is a plan, for Friend, even with a node selected.
    expect(route({ message: "what's next?", ...one() }).rule).toBe('chat')
    // Not on the board and nothing selected: a question for Friend.
    expect(route({ message: 'What is ATP?' }).rule).toBe('chat')
  })

  it('finds a node by the part of its title before or inside brackets, preferring a whole-title match', () => {
    const titled = { ...empty, nodes: [node('c', 'Calvin cycle (light-independent reactions)'), node('p', 'Photorespiration')] }
    expect(route({ message: 'What is the Calvin cycle?' }, titled).request).toMatchObject({ kind: 'explain_term', nodeId: 'c', term: 'the Calvin cycle' })
    expect(route({ message: 'what are light-independent reactions?' }, titled).request).toMatchObject({ kind: 'explain_term', nodeId: 'c' })
    const both = { ...empty, nodes: [node('c', 'Calvin cycle (light-independent reactions)'), node('exact', 'Calvin cycle')] }
    expect(route({ message: 'What is the Calvin cycle?' }, both).request).toMatchObject({ nodeId: 'exact' })
    expect(route({ message: 'What is a cycle?' }, titled).rule).toBe('chat')
  })

  it('imports a pasted outline and maps very long pasted text', () => {
    const outline = '# Cells\n- Nucleus\n- Ribosome\n## Membranes\n- Lipids'
    expect(route({ message: outline }).request).toEqual({ ...base, kind: 'import_markdown', markdown: outline })
    const long = 'Photosynthesis turns light into sugar. '.repeat(300)
    expect(long.length).toBeGreaterThan(CHAT_MESSAGE_LIMIT)
    expect(route({ message: long }).request).toMatchObject({ kind: 'generate_map', input: { kind: 'text', text: long.trim() } })
  })

  it('sends everything else to Friend with the conversation, selection and files', () => {
    const selection = { nodeIds: ['n1'], clusterIds: ['c1'] }
    expect(route({ message: 'quiz me', selection, model: { provider: 'anthropic', model: 'claude-haiku-5-5' } }).request).toEqual({
      ...base, model: { provider: 'anthropic', model: 'claude-haiku-5-5' }, kind: 'chat', conversationId: 'conv-1', message: 'quiz me', selection,
    })
    expect(route({ message: 'what should I study next?' }, board, null).request).toMatchObject({ kind: 'chat', conversationId: null })
  })
})

describe('questionTerm', () => {
  it('takes the term after the question words and leaves pronouns out', () => {
    expect(questionTerm('What does photosynthesis mean?')).toBe('photosynthesis')
    expect(questionTerm("what's ATP")).toBe('ATP')
    expect(questionTerm('Can you explain osmosis?')).toBe('osmosis')
    expect(questionTerm('explain this')).toBeNull()
    expect(questionTerm('quiz me')).toBeUndefined()
    expect(questionTerm('apa itu efek fotolistrik?')).toBe('efek fotolistrik')
    expect(questionTerm('apa artinya ini?')).toBeNull()
    expect(questionTerm('what is next')).toBeUndefined()
  })
})

describe('isOutline', () => {
  it('needs three lines that are nearly all headings or list items', () => {
    expect(isOutline('# A\n- b\n- c')).toBe(true)
    expect(isOutline('1. one\n2. two\n3. three')).toBe(true)
    expect(isOutline('- a\n- b')).toBe(false)
    expect(isOutline('# Notes\nPhotosynthesis is how plants make food.\nIt needs light.\n- and water')).toBe(false)
  })
})
