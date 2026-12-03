import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BoardView } from './App.tsx'
import { AppShell } from './app/AppShell.tsx'
import { createApi } from './api'
import './auth/auth.css'
import { t } from './i18n'
import './index.css'
import './ui/theme.css'
import { initTheme } from './ui/theme'

const root = createRoot(document.getElementById('root')!)

try {
  initTheme() // before the first render, so there's no flash of the wrong theme

  const api = createApi()
  root.render(
    <StrictMode>
      <AppShell api={api} renderBoard={(boardId, boardApi, { focusNodeId }) => <BoardView boardId={boardId} api={boardApi} focusNodeId={focusNodeId} />} />
    </StrictMode>,
  )
} catch (e) {
  // No API configured (e.g. a production build without VITE_API): say so instead of a blank page.
  console.error(e)
  root.render(
    <main className="login">
      <div className="login-card">
        <p role="alert">{t('app.notConfigured')}</p>
      </div>
    </main>,
  )
}
