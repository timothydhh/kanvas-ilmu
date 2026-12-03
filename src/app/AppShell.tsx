import { useEffect, useState, type ReactNode } from 'react'
import type { KanvasApi } from '../shared/api'
import type { OpBatch } from '../shared/ops'
import type { Id } from '../shared/types'
import { AuthProvider, RequireAuth, useAuth } from '../auth/AuthProvider'
import { LoginScreen } from '../auth/LoginScreen'
import { Dashboard } from '../dashboard/Dashboard'
import { AccountChip } from './AccountChip'
import { AiPromptDialog } from './ai/AiPromptDialog'
import { InviteAccept } from './InviteAccept'
import { boardPath, navigate, useRoute } from './router'

/**
 * The app around the canvas: login, then the dashboard at `/` and a board at `/board/:id`.
 * `renderBoard` is how the canvas plugs in (`<BoardView boardId api />` from src/App.tsx).
 */
export function AppShell({ api, renderBoard }: { api: KanvasApi; renderBoard: (boardId: string, api: KanvasApi, opts: { focusNodeId?: string }) => ReactNode }) {
  return (
    <AuthProvider api={api}>
      <RequireAuth login={<LoginScreen />}>
        <Routes api={api} renderBoard={renderBoard} />
      </RequireAuth>
    </AuthProvider>
  )
}

function Routes({ api, renderBoard }: { api: KanvasApi; renderBoard: (boardId: string, api: KanvasApi, opts: { focusNodeId?: string }) => ReactNode }) {
  const route = useRoute()
  if (route.name === 'invite') return <InviteAccept api={api} token={route.token} />
  if (route.name === 'board') return <BoardRoute api={api} boardId={route.boardId} nodeId={route.nodeId} renderBoard={renderBoard} />
  return <Dashboard api={api} onOpenBoard={(id, nodeId) => navigate(boardPath(id, nodeId))} />
}

function BoardRoute({ api, boardId, nodeId, renderBoard }: { api: KanvasApi; boardId: Id; nodeId?: Id; renderBoard: (boardId: string, api: KanvasApi, opts: { focusNodeId?: string }) => ReactNode }) {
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

  // The user accepted the proposal. Until the canvas has a proposal preview (A1.8), accepting
  // applies the whole batch through the normal op path and reports the outcome.
  const accept = async (batch: OpBatch, jobId: Id) => {
    const { version } = await api.boards.get(boardId)
    const applied: OpBatch = { ...batch, state: 'applied', baseVersion: version, author: { type: 'ai', id: jobId } }
    await api.boards.submitOps(applied)
    const nodes = batch.ops.filter((o) => o.op === 'add_node').length
    void api.ai.reportOutcome(jobId, { decision: 'accepted_all', proposedNodes: nodes, acceptedNodes: nodes }).catch(() => {})
  }

  return (
    <>
      {renderBoard(boardId, api, { focusNodeId: nodeId })}
      <AccountChip onBack={() => navigate('/')} onAskAi={session ? () => setAiOpen(true) : undefined} />
      {aiOpen && <AiPromptDialog api={api} boardId={boardId} onAccept={accept} onClose={() => setAiOpen(false)} />}
    </>
  )
}
