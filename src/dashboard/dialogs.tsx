import { useState, type FormEvent } from 'react'
import { useT } from '../i18n/useT'
import type { CreateProjectInput, ProjectType } from '../shared/api'
import { toCalendarDate } from '../settings/permissions'
import { Dialog } from '../ui/Dialog'

/** Ask for a single name (new folder, rename folder). */
export function NameDialog({ title, initial = '', submitLabel, onSubmit, onClose }: {
  title: string
  initial?: string
  submitLabel: string
  onSubmit: (name: string) => void
  onClose: () => void
}) {
  const t = useT()
  const [name, setName] = useState(initial)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim()) onSubmit(name.trim())
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="ui-field">
          <span>{t('common.name')}</span>
          <input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="ui-actions">
          <button type="button" className="ui-btn" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="ui-btn primary" disabled={!name.trim()}>{submitLabel}</button>
        </div>
      </form>
    </Dialog>
  )
}

export function NewProjectDialog({ onSubmit, onClose }: {
  onSubmit: (input: Pick<CreateProjectInput, 'name' | 'type' | 'examDate' | 'deadline'>) => void
  onClose: () => void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [type, setType] = useState<ProjectType>('study')
  const [date, setDate] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    const day = toCalendarDate(date) // a calendar day, never a timestamp: no time zone to shift it
    onSubmit({ name: name.trim(), type, ...(day ? (type === 'study' ? { examDate: day } : { deadline: day }) : {}) })
  }
  return (
    <Dialog title={t('dashboard.dialog.newProject')} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="ui-field">
          <span>{t('common.name')}</span>
          <input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="ui-field">
          <span>{t('dashboard.dialog.type')}</span>
          <select value={type} onChange={(e) => setType(e.target.value as ProjectType)}>
            <option value="study">{t('dashboard.dialog.type.study')}</option>
            <option value="project">{t('dashboard.dialog.type.project')}</option>
          </select>
        </label>
        <label className="ui-field">
          <span>{type === 'study' ? t('dashboard.dialog.examDate') : t('dashboard.dialog.deadline')}</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className="ui-actions">
          <button type="button" className="ui-btn" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="ui-btn primary" disabled={!name.trim()}>{t('common.create')}</button>
        </div>
      </form>
    </Dialog>
  )
}
