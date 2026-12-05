import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AiExplainWindow, type ExplainTurn } from './AiExplainWindow'

const noop = () => {}

describe('AiExplainWindow', () => {
  it('shows the node title and an empty prompt before any question', () => {
    const html = renderToString(
      <AiExplainWindow title="Gradient descent" turns={[]} busy={false} onAsk={noop} onClose={noop} />,
    )
    expect(html).toContain('AI ·')
    expect(html).toContain('Gradient descent')
    expect(html).toContain('Ask the AI to explain this node.')
  })

  it('renders a question and its answer as formatted HTML, not raw Markdown', () => {
    const turns: ExplainTurn[] = [
      { question: 'Explain this node more deeply.', answer: '# Idea\n\nIt **minimises** a loss.' },
    ]
    const html = renderToString(
      <AiExplainWindow title="GD" turns={turns} busy={false} onAsk={noop} onClose={noop} />,
    )
    expect(html).toContain('Explain this node more deeply.')
    expect(html).toContain('<h1>Idea</h1>')
    expect(html).toContain('<strong>minimises</strong>')
  })

  it('shows a thinking state while an answer is pending', () => {
    const turns: ExplainTurn[] = [{ question: 'Explain', answer: null }]
    const html = renderToString(
      <AiExplainWindow title="GD" turns={turns} busy onAsk={noop} onClose={noop} />,
    )
    expect(html).toContain('Thinking…')
  })

  it('shows an error when a turn failed', () => {
    const turns: ExplainTurn[] = [{ question: 'Explain', answer: null, error: 'The AI could not be reached.' }]
    const html = renderToString(
      <AiExplainWindow title="GD" turns={turns} busy={false} onAsk={noop} onClose={noop} />,
    )
    expect(html).toContain('The AI could not be reached.')
  })
})
