import { useState, type FormEvent } from 'react'
import { useT } from '../i18n/useT'
import knotLogoFull from '../assets/knot-logo-full.svg'
import { ThemeToggle } from '../ui/ThemeToggle'
import { useAuth } from './AuthProvider'
import './auth.css'

export function LoginScreen() {
  const t = useT()
  const { busy, error, emailSentTo, signInWithEmail, signInWithGoogle } = useAuth()
  const [email, setEmail] = useState('')
  // Sign up and sign in use the same methods (Google or an email link); a new account gets a profile from Google.
  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn')
  const up = mode === 'signUp'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void signInWithEmail(email)
  }

  return (
    <main className="login">
      <div className="login-theme"><ThemeToggle compact /></div>
      <div className="login-card">
        <img className="login-logo" src={knotLogoFull} alt="KNOT" />
        <div className="login-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!up} className={up ? '' : 'on'} onClick={() => setMode('signIn')}>{t('auth.tab.signIn')}</button>
          <button type="button" role="tab" aria-selected={up} className={up ? 'on' : ''} onClick={() => setMode('signUp')}>{t('auth.tab.signUp')}</button>
        </div>
        <h1>{up ? t('auth.signUp.title') : t('auth.title')}</h1>
        <p className="login-sub">{up ? t('auth.signUp.subtitle') : t('auth.subtitle')}</p>

        <button className="login-btn login-google" type="button" disabled={busy} onClick={() => void signInWithGoogle()}>
          {up ? t('auth.signUp.google') : t('auth.google')}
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
            {busy ? t('auth.email.sending') : up ? t('auth.signUp.email') : t('auth.email.submit')}
          </button>
          <p id="login-msg" className={error ? 'login-msg login-error' : 'login-msg'} role={error ? 'alert' : 'status'}>
            {error ? t(error) : emailSentTo ? t('auth.checkEmail', { email: emailSentTo }) : ''}
          </p>
        </form>
      </div>
    </main>
  )
}
