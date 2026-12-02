import { useState, type FormEvent } from 'react'
import { useT } from '../i18n/useT'
import type { CreateProjectInput, ProjectType } from '../shared/api'
import { toCalendarDate } from '../settings/permissions'
import type { Id } from '../shared/types'
import { Dialog } from '../ui/Dialog'
import type { FolderOption } from './model'
import { BLANK, templatesFor } from './templates'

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
  onSubmit: (input: Pick<CreateProjectInput, 'name' | 'type' | 'examDate' | 'deadline'>, templateId: string) => void
  onClose: () => void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [type, setType] = useState<ProjectType>('study')
  const [date, setDate] = useState('')
  const [template, setTemplate] = useState(BLANK)
  const templates = templatesFor(type)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    const day = toCalendarDate(date) // a calendar day, never a timestamp: no time zone to shift it
    onSubmit({ name: name.trim(), type, ...(day ? (type === 'study' ? { examDate: day } : { deadline: day }) : {}) }, template)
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
          <select value={type} onChange={(e) => { setType(e.target.value as ProjectType); setTemplate(BLANK) }}>
            <option value="study">{t('dashboard.dialog.type.study')}</option>
            <option value="project">{t('dashboard.dialog.type.project')}</option>
          </select>
        </label>
        <label className="ui-field">
          <span>{t('template.label')}</span>
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            <option value={BLANK}>{t('template.blank')}</option>
            {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{t(tpl.label)}</option>)}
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

/** Pick a destination folder: the keyboard- and screen-reader-friendly alternative to dragging. */
export function MoveDialog({ title, options, current, onPick, onClose }: {
  title: string
  options: FolderOption[]
  current: Id | null
  onPick: (folderId: Id | null) => void
  onClose: () => void
}) {
  const t = useT()
  return (
    <Dialog title={title} onClose={onClose}>
      <ul className="move-list">
        {options.map((o) => (
          <li key={o.id ?? 'top'} style={{ paddingLeft: o.depth * 16 }}>
            <button type="button" className="ui-btn" disabled={o.disabled || o.id === current} aria-current={o.id === current ? 'true' : undefined} onClick={() => onPick(o.id)}>
              {o.id === null ? '🗂 ' : '📁 '}{o.label}
            </button>
          </li>
        ))}
      </ul>
      <div className="ui-actions"><button type="button" className="ui-btn" onClick={onClose}>{t('common.cancel')}</button></div>
    </Dialog>
  )
}
