import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { KanvasApi, Profile, ProfilePatch } from '../shared/api'
import { isApiError } from '../shared/api'
import { useT } from '../i18n/useT'
import { ThemeToggle } from '../ui/ThemeToggle'
import './profile.css'

type Role = NonNullable<Profile['role']>
const ROLES: Role[] = ['student', 'worker', 'other']

/** Your profile (U17): photo, name, nickname, and where you study or work. */
export function ProfilePage({ api, onBack }: { api: KanvasApi; onBack: () => void }) {
  const t = useT()
  const profiles = api.profiles
  const [profile, setProfile] = useState<Profile | null>(null)
  const [draft, setDraft] = useState({ displayName: '', nickname: '', role: '' as Role | '', institution: '', company: '' })
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const load = (p: Profile) => {
    setProfile(p)
    setDraft({ displayName: p.displayName, nickname: p.nickname ?? '', role: p.role ?? '', institution: p.institution ?? '', company: p.company ?? '' })
  }
  const fail = (e: unknown) => setError(isApiError(e) ? e.message : String(e))

  useEffect(() => {
    if (profiles) profiles.me().then(load, fail)
  }, [profiles])

  if (!profiles) {
    return (
      <main className="profile-page">
        <p>{t('profile.unavailable')}</p>
        <button type="button" onClick={onBack}>← {t('profile.back')}</button>
      </main>
    )
  }

  const opt = (v: string) => (v.trim() ? v.trim() : null)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setState('saving')
    const patch: ProfilePatch = {
      displayName: draft.displayName.trim() || profile?.displayName,
      nickname: opt(draft.nickname),
      role: draft.role || null,
      institution: draft.role === 'student' ? opt(draft.institution) : null,
      company: draft.role === 'worker' ? opt(draft.company) : null,
    }
    try {
      load(await profiles.update(patch))
      setState('saved')
    } catch (err) {
      fail(err)
      setState('idle')
    }
  }

  const upload = async (f: File | undefined) => {
    if (!f) return
    setError(null)
    try {
      load(await profiles.uploadAvatar(f))
    } catch (err) {
      fail(err)
    }
  }

  const initials = (profile?.displayName ?? '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

  return (
    <main className="profile-page">
      <header className="profile-head">
        <button type="button" onClick={onBack}>← {t('profile.back')}</button>
        <ThemeToggle compact />
      </header>
      <form className="profile-card" onSubmit={save}>
        <h1>{t('profile.title')}</h1>

        <div className="profile-photo">
          {profile?.avatarUrl ? <img src={profile.avatarUrl} alt="" referrerPolicy="no-referrer" /> : <span aria-hidden>{initials}</span>}
          <div>
            <button type="button" onClick={() => file.current?.click()}>{t('profile.photo.change')}</button>
            <p className="profile-hint">{t('profile.photo.hint')}</p>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void upload(e.target.files?.[0])} />
          </div>
        </div>

        <label>
          {t('profile.name')}
          <input value={draft.displayName} maxLength={80} required onChange={(e) => setDraft({ ...draft, displayName: e.target.value })} />
        </label>
        <label>
          {t('profile.nickname')}
          <input value={draft.nickname} maxLength={40} onChange={(e) => setDraft({ ...draft, nickname: e.target.value })} />
        </label>

        <fieldset className="profile-roles">
          <legend>{t('profile.role')}</legend>
          {ROLES.map((r) => (
            <label key={r}>
              <input type="radio" name="role" checked={draft.role === r} onChange={() => setDraft({ ...draft, role: r })} />
              {t(`profile.role.${r}`)}
            </label>
          ))}
        </fieldset>

        {draft.role === 'student' && (
          <label>
            {t('profile.institution')}
            <input value={draft.institution} maxLength={120} placeholder="BINUS University" onChange={(e) => setDraft({ ...draft, institution: e.target.value })} />
          </label>
        )}
        {draft.role === 'worker' && (
          <label>
            {t('profile.company')}
            <input value={draft.company} maxLength={120} onChange={(e) => setDraft({ ...draft, company: e.target.value })} />
          </label>
        )}

        <div className="profile-actions">
          <button className="profile-save" type="submit" disabled={state === 'saving' || !profile}>
            {state === 'saving' ? t('profile.saving') : t('profile.save')}
          </button>
          <span role="status">{state === 'saved' ? t('profile.saved') : ''}</span>
        </div>
        {error && <p className="profile-error" role="alert">{error}</p>}
      </form>
    </main>
  )
}
