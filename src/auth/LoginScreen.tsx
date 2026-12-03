import { useState, type FormEvent } from 'react'
import { useT } from '../i18n/useT'
import { ThemeToggle } from '../ui/ThemeToggle'
import { useAuth } from './AuthProvider'
import './auth.css'

export function LoginScreen() {
  const t = useT()
  const { busy, error, emailSentTo, signInWithEmail, signInWithGoogle } = useAuth()
  const [email, setEmail] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void signInWithEmail(email)
  }

  return (
    <main className="login">
      <div className="login-theme"><ThemeToggle compact /></div>
      <div className="login-card">
        <h1>{t('auth.title')}</h1>
        <p className="login-sub">{t('auth.subtitle')}</p>

        <button className="login-btn login-google" type="button" disabled={busy} onClick={() => void signInWithGoogle()}>
          {t('auth.google')}
        </button>
        <div className="login-or"><span>{t('auth.or')}</span></div>

        <form onSubmit={submit} noValidate>
          <label htmlFor="login-email">{t('auth.email.label')}</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            autoFocus
            value={email}
            placeholder={t('auth.email.placeholder')}
            aria-invalid={error === 'auth.email.invalid'}
            aria-describedby="login-msg"
            onChange={(e) => setEmail(e.target.value)}
          />
          <button className="login-btn login-primary" type="submit" disabled={busy || !email.trim()}>
            {busy ? t('auth.email.sending') : t('auth.email.submit')}
          </button>
          <p id="login-msg" className={error ? 'login-msg login-error' : 'login-msg'} role={error ? 'alert' : 'status'}>
            {error ? t(error) : emailSentTo ? t('auth.checkEmail', { email: emailSentTo }) : ''}
          </p>
        </form>
      </div>
    </main>
  )
}
