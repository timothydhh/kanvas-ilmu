import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { AppShell } from './app/AppShell.tsx'
import { createApi } from './api'
import './index.css'

const api = createApi()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppShell api={api}>
      <App />
    </AppShell>
  </StrictMode>,
)
