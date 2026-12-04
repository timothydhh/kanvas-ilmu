import { describe, expect, it } from 'vitest'
import { demoBoard } from '../../../../src/shared/fixtures/demoBoard'
import { chipLabel, masteryAfter, nextQuestion, pickedOption, quizScope, quizState } from './quiz'
import { chipText } from './state'

const nodeOf = (id: string) => demoBoard.nodes.find((n) => n.id === id)!
const boxOf = (id: string) => demoBoard.clusters.find((c) => c.id === id)!
const written = (about: string) => ({ about, q: `What is ${about}?`, options: ['This', 'That', 'Neither'], answer: 2 })

describe('quizScope (Friend FR9)', () => {
  it('covers a box, a node, several nodes or the whole map, in path order', () => {
    expect(quizScope(demoBoard, { kind: 'box', box: boxOf('c2') })).toEqual(['n4', 'n5', 'n6'])
    expect(quizScope(demoBoard, { kind: 'node', node: nodeOf('n8') })).toEqual(['n8'])
    expect(quizScope(demoBoard, { kind: 'nodes', nodes: [nodeOf('n9'), nodeOf('n7')] })).toEqual(['n7', 'n9'])
    expect(quizScope(demoBoard, null)).toHaveLength(12)
  })
})

describe('nextQuestion (Friend FR9)', () => {
  it("asks the node's own quiz question instead of the model's", () => {
    // Tokenization has one stored question: "What does tokenization produce?"
    expect(nextQuestion(demoBoard, { scope: ['n1', 'n2'], asked: [] }, written('Tokenization'))).toEqual({
      nodeId: 'n1',
      q: 'What does tokenization produce?',
      options: ['Random numbers', 'Tokens', 'Images'],
      answer: 1,
    })
  })

  it("uses the model's question once the node's own are used up, or when it has none", () => {
    expect(nextQuestion(demoBoard, { scope: ['n1'], asked: ['n1'] }, written('Tokenization'))).toMatchObject({ nodeId: 'n1', q: 'What is Tokenization?', answer: 2 })
    expect(nextQuestion(demoBoard, { scope: ['n7', 'n8', 'n9'], asked: [] }, written('Attention'))).toMatchObject({ nodeId: 'n8', q: 'What is Attention?' })
  })

  it('ties a question to the only node in the quiz even when "about" names it differently', () => {
    expect(nextQuestion(demoBoard, { scope: ['n8'], asked: [] }, written('self-attention weights'))).toMatchObject({ nodeId: 'n8' })
  })

  it('asks a question about nothing in the quiz without a node, so its answer updates no mastery', () => {
    expect(nextQuestion(demoBoard, { scope: ['n7', 'n8'], asked: [] }, written('Photosynthesis'))).toMatchObject({ nodeId: null, q: 'What is Photosynthesis?' })
  })

  it('ends the quiz when the model writes no question, or one whose answer is not an option', () => {
    expect(nextQuestion(demoBoard, { scope: ['n8'], asked: [] }, undefined)).toBeNull()
    expect(nextQuestion(demoBoard, { scope: ['n8'], asked: [] }, { ...written('Attention'), answer: 3 })).toBeNull()
  })

  it('records each question in the state it is stored with', () => {
    const q = { nodeId: 'n2', q: 'Q?', options: ['a', 'b'], answer: 0 }
    expect(quizState({ scope: ['n1', 'n2'], asked: ['n1'], graded: 1, right: 1 }, q)).toEqual({ kind: 'quiz', scope: ['n1', 'n2'], asked: ['n1', 'n2'], graded: 1, right: 1, ...q })
  })
})

describe('grading (Friend FR9, LX K2)', () => {
  const options = ['Random numbers', 'Tokens', 'Images']

  it('reads the option a message picks by its text, letter or number', () => {
    expect(pickedOption('tokens!', options, chipText)).toBe(1)
    expect(pickedOption('B', options, chipText)).toBe(1)
    expect(pickedOption('c)', options, chipText)).toBe(2)
    expect(pickedOption('1', options, chipText)).toBe(0)
  })

  it('leaves an answer in words, or a letter past the options, to the model', () => {
    expect(pickedOption('I think it makes tokens', options, chipText)).toBeNull()
    expect(pickedOption('d', options, chipText)).toBeNull()
  })

  it('matches a tap on a chip whose long option was cut', () => {
    const long = `A ${'very '.repeat(20)}long option`
    expect(chipLabel(long)).toHaveLength(60)
    expect(pickedOption(chipLabel(long), ['Short', long], chipText)).toBe(1)
  })

  it('understood after a right answer; needs review after a wrong one on something understood; learning otherwise', () => {
    expect(masteryAfter(undefined, true)).toBe('mastered')
    expect(masteryAfter('learning', true)).toBe('mastered')
    expect(masteryAfter('mastered', true)).toBeNull()
    expect(masteryAfter(undefined, false)).toBe('learning')
    expect(masteryAfter('learning', false)).toBeNull()
    expect(masteryAfter('mastered', false)).toBe('review')
    expect(masteryAfter('review', false)).toBeNull()
    expect(masteryAfter('review', true)).toBe('mastered')
  })
})
