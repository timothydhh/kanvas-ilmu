import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createMockApi } from '../api'
import { AssistantWindow } from './AssistantWindow'

// No DOM in these tests: a server render checks the window draws its first frame without throwing.
const render = (props: Partial<Parameters<typeof AssistantWindow>[0]> = {}) =>
  renderToString(<AssistantWindow api={createMockApi()} boardId="b1" userId="u1" onClose={() => {}} onProposal={() => {}} {...props} />)

describe('AssistantWindow', () => {
  it('opens on suggestions and an empty composer', () => {
    const html = render()
    expect(html).toContain('aria-label="Assistant"')
    expect(html).toContain('Map a file')
    expect(html).toContain('Ask anything, or attach a file')
    expect(html).toMatch(/<button type="submit" class="assistant-send" disabled="">Send<\/button>/)
  })

  it('shows the selected nodes as chips and asks about them', () => {
    const html = render({ initialSelection: [{ id: 'n1', title: 'Photoelectric effect' }] })
    expect(html).toContain('Photoelectric effect')
    expect(html).toContain('Ask about the selected nodes')
  })
})
