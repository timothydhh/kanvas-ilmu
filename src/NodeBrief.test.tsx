import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import NodeBrief from './NodeBrief'
import type { ViewNode } from './types'

// A node you made yourself: not in a box, title only.
const node = { id: 'n1', kind: 'concept', clusterId: '', title: 'My idea', type: '', status: 'new', x: 0, y: 0, comments: [] } as unknown as ViewNode
const base = { node, status: 'new' as const, layerLabel: 'You', connections: [], onClose() {}, onSetStatus() {}, onSpawn() {}, onAddComment() {}, onFocusNode() {} }

describe('NodeBrief', () => {
  it('opens for a loose node instead of crashing (was a blank page)', () => {
    const html = renderToString(<NodeBrief {...base} />)
    expect(html).toContain('Loose node')
    expect(html).toContain('No content yet.')
  })

  it('lets an editor write the content and ask AI about the node', () => {
    const html = renderToString(<NodeBrief {...base} canEdit onPatchText={() => {}} onAskAi={() => {}} />)
    expect(html).toContain('Write the content of this node')
    expect(html).toContain('Ask AI about this node')
  })
})
