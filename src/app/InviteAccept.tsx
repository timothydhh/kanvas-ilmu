import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n/useT'
import type { KanvasApi } from '../shared/api'
import '../auth/auth.css'
import { navigate } from './router'

/** `/invite/:token`: join the project, then go to the dashboard. */
export function InviteAccept({ api, token }: { api: KanvasApi; token: string }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return // StrictMode runs effects twice; accept once
    started.current = true
    api.sharing.acceptInvite(token).then(() => navigate('/', { replace: true }), () => setFailed(true))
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
