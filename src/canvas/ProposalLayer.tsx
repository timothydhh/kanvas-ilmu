import type { CSSProperties } from 'react'
import { THEME_COLOR, NODE_H, NODE_W } from '../theme'
import type { BoardSnapshot, Id } from '../shared/types'
import { edgeGeometry, type Pos } from './geometry'
import { edgeText } from '../store/view'
import './proposal.css'

/**
 * The AI's proposal drawn as ghost cards in the world layer (A1.8). Nothing here is on the board yet.
 * `onAcceptBox` is set when the proposal can be taken one box at a time.
 */
export function ProposalLayer({ ghosts, board, onAcceptBox, detailed }: {
  ghosts: BoardSnapshot
  /** The current board, so edges from a ghost to an existing node can find that node. */
  board: BoardSnapshot
  onAcceptBox?: (id: Id) => void
  detailed: boolean
}) {
  const pos = new Map<Id, Pos>([...board.nodes, ...ghosts.nodes].map((n) => [n.id, n]))
  const ghostObstacles = {
    nodes: [...board.nodes, ...ghosts.nodes].map((n) => ({ x: n.x, y: n.y, w: ('w' in n && typeof n.w === 'number' ? n.w : NODE_W), h: ('h' in n && typeof n.h === 'number' ? n.h : NODE_H) })),
    boxes: [...board.clusters, ...ghosts.clusters].map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h })),
  }
  return (
    <>
      {ghosts.clusters.map((c) => (
        <div key={c.id} className="cluster ghost" style={{ left: c.x, top: c.y, width: c.w, height: c.h, '--c': THEME_COLOR[c.theme] } as CSSProperties}>
          <div className="cluster-label">
            <span className="cluster-dot" />
            <span className="cluster-name">{c.name}</span>
            {onAcceptBox && (
              <button type="button" className="ghost-accept" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onAcceptBox(c.id) }}>
                Add this box
              </button>
            )}
          </div>
        </div>
      ))}
      <svg className="edges ghost-edges" width="3200" height="2200">
        {ghosts.edges.map((e) => {
          const a = pos.get(e.from)
          const b = pos.get(e.to)
          if (!a || !b) return null
          const { d, mid } = edgeGeometry(a, b, ghostObstacles)
          return (
            <g key={e.id} className="edge ghost">
              <path d={d} />
              {detailed && (
                <foreignObject x={mid.x - 70} y={mid.y - 13} width={140} height={26}>
                  <div className="edge-pill">{edgeText(e)}</div>
                </foreignObject>
              )}
            </g>
          )
        })}
      </svg>
      {ghosts.nodes.map((n) => (
        <div key={n.id} className="node ghost" style={{ left: n.x, top: n.y, width: NODE_W }}>
          <div className="node-head">
            <span className="node-type">{n.type ?? ''}</span>
          </div>
          <div className="node-title">{n.title}</div>
          {detailed && n.takeaway && <div className="node-takeaway">{n.takeaway}</div>}
        </div>
      ))}
    </>
  )
}
