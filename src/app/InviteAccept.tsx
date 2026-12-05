import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n/useT'
import type { KanvasApi } from '../shared/api'
import '../auth/auth.css'
import { boardPath, navigate } from './router'

/**
 * Accepts the invite and returns where to go: the project's first canvas, or the dashboard if it has none
 * (or its boards can't be listed; the dashboard still shows the project). Rejects if the invite is refused.
 */
export async function joinAndFindCanvas(api: Pick<KanvasApi, 'sharing' | 'boards'>, token: string): Promise<string> {
  const project = await api.sharing.acceptInvite(token)
  const boards = await api.boards.list(project.id).catch(() => [])
  return boards[0] ? boardPath(boards[0].id) : '/'
}

/** `/invite/:token`: join the project, then open its canvas (the dashboard if it has no board yet). */
export function InviteAccept({ api, token }: { api: KanvasApi; token: string }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return // StrictMode runs effects twice; accept once
    started.current = true
    joinAndFindCanvas(api, token).then((path) => navigate(path, { replace: true }), () => setFailed(true))
  }, [api, token])
  return (
    <main className="login">
      <div className="login-card">
        <p role="status">{failed ? t('invite.invalid') : t('invite.joining')}</p>
        {failed && <button className="login-btn" type="button" onClick={() => navigate('/', { replace: true })}>{t('invite.home')}</button>}
      </div>
    </main>
  )
}
