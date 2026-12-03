/** Canvas tools and their single-key shortcuts (A1.1). */
export type Tool = 'select' | 'hand' | 'box' | 'node' | 'sticky' | 'text' | 'connect'

export interface ToolInfo {
  id: Tool
  key: string
  label: string
  icon: string
  /** Needs permission to edit the board. */
  edit: boolean
  hint: string
}

export const TOOLS: ToolInfo[] = [
  { id: 'select', key: 'v', label: 'Select', icon: '↖', edit: false, hint: 'Click to select, drag the canvas to pan' },
  { id: 'hand', key: 'h', label: 'Hand', icon: '✋', edit: false, hint: 'Drag anywhere to pan' },
  { id: 'box', key: 'b', label: 'Box', icon: '▭', edit: true, hint: 'Drag to draw a box, or click to drop one' },
  { id: 'node', key: 'n', label: 'Node', icon: '◻', edit: true, hint: 'Click to place a node' },
  { id: 'sticky', key: 's', label: 'Sticky note', icon: '🗒', edit: true, hint: 'Click to place a sticky note' },
  { id: 'text', key: 't', label: 'Text', icon: 'T', edit: true, hint: 'Click to place a text label' },
  { id: 'connect', key: 'c', label: 'Connector', icon: '⤳', edit: true, hint: 'Click a node, then the node to connect it to' },
]

export const TOOL_BY_KEY = new Map(TOOLS.map((t) => [t.key, t]))
/** Tools that drop something where you click. */
export const PLACE_TOOLS: ReadonlySet<Tool> = new Set(['node', 'sticky', 'text'])
