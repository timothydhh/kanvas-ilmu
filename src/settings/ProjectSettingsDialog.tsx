import { useState, type FormEvent } from 'react'
import { useT } from '../i18n/useT'
import type { KanvasApi, Project, UpdateProjectInput } from '../shared/api'
import { apiErrorKey } from '../ui/apiErrorKey'
import { Dialog } from '../ui/Dialog'
import { can, dateInputValue, toCalendarDate } from './permissions'

/** Name and exam date / deadline (D8). Read-only below the editor role. */
export function ProjectSettingsDialog({ api, project, onClose, onSaved }: {
  api: KanvasApi
  project: Project
  onClose: () => void
  onSaved: () => void
}) {
  const t = useT()
  const editable = can(project.role, 'edit')
  const study = project.type === 'study'
  const [name, setName] = useState(project.name)
  const [date, setDate] = useState(dateInputValue(study ? project.examDate : project.deadline))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof apiErrorKey> | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!editable || !name.trim()) return
    const patch: UpdateProjectInput = { name: name.trim() }
    // An emptied field clears the stored date (C-2 takes null); an unchanged empty one sends nothing.
    const key = study ? 'examDate' : 'deadline'
    const day = toCalendarDate(date)
    if (day) patch[key] = day
    else if (project[key]) patch[key] = null
    setBusy(true)
    setError(null)
    try {
      await api.projects.update(project.id, patch)
      onSaved()
      onClose()
    } catch (err) {
      setError(apiErrorKey(err))
      setBusy(false)
    }
  }

  return (
    <Dialog title={t('settings.title')} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        {!editable && <p className="ui-note">{t('settings.readOnly')}</p>}
        <label className="ui-field">
          <span>{t('common.name')}</span>
          <input value={name} maxLength={100} disabled={!editable} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="ui-field">
          <span>{study ? t('settings.examDate') : t('settings.deadline')}</span>
          <input type="date" value={date} disabled={!editable} onChange={(e) => setDate(e.target.value)} />
        </label>
        {error && <p className="ui-error" role="alert">{t(error)}</p>}
        <div className="ui-actions">
          <button type="button" className="ui-btn" onClick={onClose}>{editable ? t('common.cancel') : t('common.close')}</button>
          {editable && <button type="submit" className="ui-btn primary" disabled={busy || !name.trim()}>{t('common.save')}</button>}
        </div>
      </form>
    </Dialog>
  )
}
