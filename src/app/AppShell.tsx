import type { ReactNode } from 'react'
import type { KanvasApi } from '../shared/api'
import { AuthProvider, RequireAuth } from '../auth/AuthProvider'
import { LoginScreen } from '../auth/LoginScreen'
import { Dashboard } from '../dashboard/Dashboard'
import { AccountChip } from './AccountChip'
import { InviteAccept } from './InviteAccept'
import { boardPath, navigate, useRoute } from './router'

/**
 * The app around the canvas: login, then the dashboard at `/` and a board at `/board/:id`.
 * `renderBoard` is how the canvas plugs in (Kiro's `<BoardView boardId api />` once it exists).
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
  if (route.name === 'board') {
    return (
      <>
        {renderBoard(route.boardId, api, { focusNodeId: route.nodeId })}
        <AccountChip api={api} onBack={() => navigate('/')} />
      </>
    )
  }
  return <Dashboard api={api} onOpenBoard={(id, nodeId) => navigate(boardPath(id, nodeId))} />
}
