import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { AppShell } from './app/AppShell.tsx'
import { createApi } from './api'
import './index.css'

const api = createApi()

// Until Kiro exports <BoardView boardId api />, every board route shows the prototype canvas.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppShell api={api} renderBoard={() => <App />} />
  </StrictMode>,
)
