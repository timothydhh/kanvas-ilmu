import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { KanvasApi } from '../shared/api'
import type { AiJobOutcome } from '../shared/ai'
import type { OpBatch } from '../shared/ops'
import type { Id } from '../shared/types'
import { AuthProvider, RequireAuth, useAuth } from '../auth/AuthProvider'
import { LoginScreen } from '../auth/LoginScreen'
import { Dashboard } from '../dashboard/Dashboard'
import { AccountChip } from './AccountChip'
import { ProfilePage } from '../profile/ProfilePage'
import { AssistantWindow, SELECTION_EVENT, type SelectedNode } from '../assistant/AssistantWindow'
import { InviteAccept } from './InviteAccept'
import { boardPath, navigate, useRoute } from './router'

/** What the shell passes to the canvas for the board route. */
export interface BoardOpts {
  /** Jump to this node (from search). */
  focusNodeId?: string
  /** An AI proposal to review on the canvas. With `accept`, the user already accepted it in the assistant. */
  proposal?: { jobId: Id; batch: OpBatch; accept?: boolean }
  /** The canvas reports the user's decision so the outcome can be logged. */
  onProposalResolved?: (jobId: Id, outcome: AiJobOutcome) => void
  /** The viewer's presence identity (U20-A), from the signed-in session. */
  me?: import('../shared/realtime').PresenceSelf
}

/**
 * The app around the canvas: login, then the dashboard at `/` and a board at `/board/:id`.
 * `renderBoard` is how the canvas plugs in (`<BoardView boardId api />` from src/App.tsx).
 */
export function AppShell({ api, renderBoard }: { api: KanvasApi; renderBoard: (boardId: string, api: KanvasApi, opts: BoardOpts) => ReactNode }) {
  return (
    <AuthProvider api={api}>
      <RequireAuth login={<LoginScreen />}>
        <Routes api={api} renderBoard={renderBoard} />
      </RequireAuth>
    </AuthProvider>
  )
}

function Routes({ api, renderBoard }: { api: KanvasApi; renderBoard: (boardId: string, api: KanvasApi, opts: BoardOpts) => ReactNode }) {
  const route = useRoute()
  if (route.name === 'invite') return <InviteAccept api={api} token={route.token} />
  if (route.name === 'profile') return <ProfilePage api={api} onBack={() => (window.history.length > 1 ? window.history.back() : navigate('/'))} />
  if (route.name === 'board') return <BoardRoute api={api} boardId={route.boardId} nodeId={route.nodeId} renderBoard={renderBoard} />
  return <Dashboard api={api} onOpenBoard={(id, nodeId) => navigate(boardPath(id, nodeId))} />
}

function BoardRoute({ api, boardId, nodeId, renderBoard }: { api: KanvasApi; boardId: Id; nodeId?: Id; renderBoard: (boardId: string, api: KanvasApi, opts: BoardOpts) => ReactNode }) {
  const { session } = useAuth()
  const [aiOpen, setAiOpen] = useState(false)
  // The canvas's selection, kept here (not in state, so the canvas doesn't re-render) for when the assistant opens.
  const selection = useRef<SelectedNode[]>([])
  const [startNodes, setStartNodes] = useState<SelectedNode[]>([])
  const open = (nodes?: SelectedNode[]) => {
    setStartNodes(nodes ?? selection.current)
    setAiOpen(true)
  }

  // Cmd/Ctrl+J opens or closes the assistant (U11). The `/` shortcut belongs to the canvas toolbar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        setStartNodes(selection.current)
        setAiOpen((o) => !o)
      }
      // U5: Alt+Left goes back to the previous page (the dashboard from a board).
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); navigate('/') }
    }
    // The canvas toolbar (and its `/` key) asks for the assistant with this event; `detail.nodes` picks the nodes to ask about.
    const onAsk = (e: Event) => open((e as CustomEvent<{ nodes?: SelectedNode[] } | null>).detail?.nodes)
    const onSelection = (e: Event) => { selection.current = (e as CustomEvent<{ nodes?: SelectedNode[] }>).detail?.nodes ?? [] }
    window.addEventListener('keydown', onKey)
    window.addEventListener('kanvas:ask-ai', onAsk)
    window.addEventListener(SELECTION_EVENT, onSelection)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('kanvas:ask-ai', onAsk)
      window.removeEventListener(SELECTION_EVENT, onSelection)
    }
  }, [])

  // The assistant hands over a proposal; the canvas shows it as ghost cards, or adds it when it was accepted in the chat.
  const [proposal, setProposal] = useState<{ jobId: Id; batch: OpBatch; accept?: boolean } | undefined>()
  const [decided, setDecided] = useState<{ jobId: Id; outcome: AiJobOutcome } | undefined>()
  const show = (batch: OpBatch, jobId: Id, accept: boolean) => setProposal({ jobId, batch, ...(accept ? { accept } : {}) })
  const resolved = (jobId: Id, outcome: AiJobOutcome) => {
    setProposal(undefined)
    setDecided({ jobId, outcome })
    void api.ai.reportOutcome(jobId, outcome).catch(() => {})
  }
  return (
    <>
      {renderBoard(boardId, api, {
        focusNodeId: nodeId,
        proposal,
        onProposalResolved: resolved,
        me: session ? { userId: session.user.id, displayName: session.user.name || session.user.email, avatarUrl: session.user.avatarUrl } : undefined,
      })}
      <AccountChip onBack={() => navigate('/')} onAskAi={session ? () => open() : undefined} />
      {aiOpen && session && (
        <AssistantWindow key={boardId} api={api} boardId={boardId} userId={session.user.id} onClose={() => setAiOpen(false)} onProposal={show} decided={decided} initialSelection={startNodes} />
      )}
    </>
  )
}
