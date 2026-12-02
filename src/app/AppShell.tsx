import type { ReactNode } from 'react'
import type { KanvasApi } from '../shared/api'
import { AuthProvider, RequireAuth } from '../auth/AuthProvider'
import { LoginScreen } from '../auth/LoginScreen'
import { AccountChip } from './AccountChip'

/**
 * The app around the canvas. For now: logged-out users see the login screen,
 * everyone else sees `children` (the canvas). Routing and the dashboard join here later.
 */
export function AppShell({ api, children }: { api: KanvasApi; children: ReactNode }) {
  return (
    <AuthProvider api={api}>
      <RequireAuth login={<LoginScreen />}>
        {children}
        <AccountChip />
      </RequireAuth>
    </AuthProvider>
  )
}
