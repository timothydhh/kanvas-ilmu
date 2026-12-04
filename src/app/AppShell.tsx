import { useEffect, useState, type ReactNode } from 'react'
import type { KanvasApi } from '../shared/api'
import type { AiJobOutcome } from '../shared/ai'
import type { OpBatch } from '../shared/ops'
import type { Id } from '../shared/types'
import { AuthProvider, RequireAuth, useAuth } from '../auth/AuthProvider'
import { LoginScreen } from '../auth/LoginScreen'
import { Dashboard } from '../dashboard/Dashboard'
import { AccountChip } from './AccountChip'
import { AiPromptDialog } from './ai/AiPromptDialog'
import { ProfilePage } from '../profile/ProfilePage'
import { InviteAccept } from './InviteAccept'
import { boardPath, navigate, useRoute } from './router'

/** What the shell passes to the canvas for the board route. */
export interface BoardOpts {
  /** Jump to this node (from search). */
  focusNodeId?: string
  /** An AI proposal to review on the canvas. */
  proposal?: { jobId: Id; batch: OpBatch }
  /** The canvas reports the user's decision so the outcome can be logged. */
  onProposalResolved?: (jobId: Id, outcome: AiJobOutcome) => void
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

  // Cmd/Ctrl+J opens the AI prompt (PRD A1.7). The `/` shortcut belongs to the canvas toolbar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') { e.preventDefault(); setAiOpen(true) }
    }
    // The canvas toolbar (and its `/` key) asks for the dialog with this event.
    const onAsk = () => setAiOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('kanvas:ask-ai', onAsk)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('kanvas:ask-ai', onAsk)
    }
  }, [])

  // The dialog hands over the AI's proposal; the canvas shows it as ghost cards and adds it only when the user accepts.
  const [proposal, setProposal] = useState<{ jobId: Id; batch: OpBatch } | undefined>()
  const accept = (batch: OpBatch, jobId: Id) => setProposal({ jobId, batch })
  const resolved = (jobId: Id, outcome: AiJobOutcome) => {
    setProposal(undefined)
    void api.ai.reportOutcome(jobId, outcome).catch(() => {})
  }
  return (
    <>
      {renderBoard(boardId, api, { focusNodeId: nodeId, proposal, onProposalResolved: resolved })}
      <AccountChip onBack={() => navigate('/')} onAskAi={session ? () => setAiOpen(true) : undefined} />
      {aiOpen && <AiPromptDialog api={api} boardId={boardId} onAccept={accept} onClose={() => setAiOpen(false)} />}
    </>
  )
}
