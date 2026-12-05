import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useT } from '../i18n/useT'
import { useAuth } from '../auth/AuthProvider'
import { initials } from '../dashboard/model'
import { isApiError, type InviteLink, type KanvasApi, type Member, type Project, type Role } from '../shared/api'
import { apiErrorKey } from '../ui/apiErrorKey'
import { Dialog } from '../ui/Dialog'
import type { StringKey } from '../i18n'
import { ASSIGNABLE_ROLES, can } from './permissions'
import './settings.css'

type AssignableRole = (typeof ASSIGNABLE_ROLES)[number]
const roleLabel = (r: Role): StringKey => (r === 'owner' ? 'share.owner' : (`share.role.${r}` as StringKey))

/** Members, roles, email invites and invite links (C1 UI). Only the owner can change anything. */
export function ShareDialog({ api, project, onClose, onChanged }: {
  api: Pick<KanvasApi, 'sharing'>
  project: Project
  onClose: () => void
  onChanged: () => void
}) {
  const t = useT()
  const { session } = useAuth()
  const me = session?.user.id
  const manage = can(project.role, 'manage')
  const [members, setMembers] = useState<Member[] | null>(null)
  const [error, setError] = useState<StringKey | null>(null)
  const [email, setEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<AssignableRole>('editor')
  const [linkRole, setLinkRole] = useState<AssignableRole>('viewer')
  const [link, setLink] = useState<InviteLink | null>(null)
  const [copied, setCopied] = useState(false)

  const refresh = useCallback(async () => {
    try { setMembers(await api.sharing.listMembers(project.id)) } catch (e) { setError(apiErrorKey(e)) }
  }, [api, project.id])
  useEffect(() => { void refresh() }, [refresh])

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setError(null)
    try {
      await fn()
      after?.()
      await refresh()
      onChanged()
    } catch (e) {
      setError(isApiError(e) && e.code === 'conflict' ? 'share.invite.exists' : apiErrorKey(e))
    }
  }

  const invite = (e: FormEvent) => {
    e.preventDefault()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('auth.email.invalid')
    void act(() => api.sharing.invite(project.id, email.trim(), inviteRole), () => setEmail(''))
  }
  const copy = async () => {
    if (!link) return
    try { await navigator.clipboard.writeText(link.url); setCopied(true) } catch { /* the field is selectable as a fallback */ }
  }

  return (
    <Dialog title={t('share.title', { name: project.name })} onClose={onClose}>
      {!manage && <p className="ui-note">{t('share.readOnly')}</p>}
      <h3 className="ui-h3">{t('share.members')}</h3>
      <ul className="members">
        {members?.map((m) => {
          const self = m.userId === me
          return (
            <li key={m.userId}>
              <b className="avatar">{initials(m.name)}</b>
              <span className="who">
                <span>{m.name}{self && <em> ({t('share.you')})</em>}{m.pending && <i className="badge">{t('share.pending')}</i>}</span>
                <small>{m.email}</small>
              </span>
              {manage && m.role !== 'owner' ? (
                <select
                  aria-label={t('share.role.label')}
                  value={m.role}
                  onChange={(e) => void act(() => api.sharing.updateRole(project.id, m.userId, e.target.value as Role))}
                >
                  {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(roleLabel(r))}</option>)}
                </select>
              ) : (
                <span className="role">{t(roleLabel(m.role))}</span>
              )}
              {m.role !== 'owner' && (manage || self) && (
                <button
                  type="button"
                  className="ui-icon-btn"
                  aria-label={self && !manage ? t('share.leave') : t('share.remove', { name: m.name })}
                  title={self && !manage ? t('share.leave') : t('share.remove', { name: m.name })}
                  onClick={() => void act(() => api.sharing.removeMember(project.id, m.userId), self ? () => { onClose() } : undefined)}
                >×</button>
              )}
            </li>
          )
        })}
      </ul>

      {manage && (
        <>
          <h3 className="ui-h3">{t('share.invite.heading')}</h3>
          <form className="row" onSubmit={invite} noValidate>
            <input type="email" aria-label={t('auth.email.label')} placeholder={t('auth.email.placeholder')} value={email} onChange={(e) => setEmail(e.target.value)} />
            <select aria-label={t('share.role.label')} value={inviteRole} onChange={(e) => setInviteRole(e.target.value as AssignableRole)}>
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(roleLabel(r))}</option>)}
            </select>
            <button type="submit" className="ui-btn primary" disabled={!email.trim()}>{t('share.invite.submit')}</button>
          </form>

          <h3 className="ui-h3">{t('share.link.heading')}</h3>
          <div className="row">
            <select aria-label={t('share.role.label')} value={linkRole} onChange={(e) => { setLinkRole(e.target.value as AssignableRole); setLink(null); setCopied(false) }}>
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{t(roleLabel(r))}</option>)}
            </select>
            <button type="button" className="ui-btn" onClick={() => void act(async () => { setLink(await api.sharing.createInviteLink(project.id, linkRole)); setCopied(false) })}>{t('share.link.create')}</button>
          </div>
          {link && (
            <>
              <div className="row">
                <input readOnly value={link.url} aria-label={t('share.link.heading')} onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="ui-btn" onClick={() => void copy()}>{copied ? t('share.link.copied') : t('share.link.copy')}</button>
              </div>
              {link.expiresAt && <p className="ui-note">{t('share.link.expires', { role: t(roleLabel(link.role)), date: new Date(link.expiresAt).toLocaleDateString() })}</p>}
            </>
          )}
        </>
      )}
      {error && <p className="ui-error" role="alert">{t(error)}</p>}
      <div className="ui-actions"><button type="button" className="ui-btn" onClick={onClose}>{t('common.close')}</button></div>
    </Dialog>
  )
}
