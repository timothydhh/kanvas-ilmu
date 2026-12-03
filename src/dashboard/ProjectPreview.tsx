import { useEffect, useState } from 'react'
import { useT } from '../i18n/useT'
import type { KanvasApi, Project } from '../shared/api'
import type { BoardSnapshot, Id } from '../shared/types'
import { formatCalendarDay, initials, thumbnail } from './model'

const FILL: Record<string, string> = { emerald: '#34d399', amber: '#fbbf24', indigo: '#818cf8', teal: '#2dd4bf' }

/** The big view of a project inside an ExpandCard: a large map, the facts, and a way in. */
export function ProjectPreview({ api, project, onOpen }: { api: KanvasApi; project: Project; onOpen: (boardId: Id) => void }) {
  const t = useT()
  const [board, setBoard] = useState<{ id: Id; snapshot: BoardSnapshot } | null | 'none'>(null)

  useEffect(() => {
    let live = true
    setBoard(null)
    api.boards.list(project.id)
      .then((bs) => (bs[0] ? api.boards.get(bs[0].id) : null))
      .then((b) => live && setBoard(b ? { id: b.id, snapshot: b.snapshot } : 'none'))
      .catch(() => live && setBoard('none'))
    return () => { live = false }
  }, [api, project.id])

  const th = board && board !== 'none' ? thumbnail(board.snapshot, 720, 400, 16) : null
  const day = project.type === 'study' ? project.examDate : project.deadline
  const percent = Math.round(project.progress * 100)

  return (
    <article className="preview">
      <header>
        <h2>{project.name}</h2>
        <p className="preview-sub">
          <span className="proj-chip">{project.type === 'study' ? t('dashboard.project.study') : t('dashboard.project.work')}</span>
          <span>{t(project.type === 'study' ? 'dashboard.project.covered' : 'dashboard.project.done', { percent })}</span>
          {day && <span>{t(project.type === 'study' ? 'preview.exam' : 'preview.deadline', { date: formatCalendarDay(day) })}</span>}
        </p>
      </header>

      <div className="preview-map">
        {th && (th.boxes.length || th.dots.length) ? (
          <svg viewBox={`0 0 ${th.width} ${th.height}`} role="img" aria-label={t('preview.mapLabel', { name: project.name })}>
            {th.boxes.map((b, i) => <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx={8} fill={FILL[b.theme] ?? '#94a3b8'} fillOpacity={0.14} stroke={FILL[b.theme] ?? '#94a3b8'} strokeOpacity={0.55} />)}
            {th.dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={4} fill="currentColor" fillOpacity={0.85} />)}
          </svg>
        ) : (
          <p className="preview-empty">{board === null ? t('common.loading') : t('dashboard.project.empty')}</p>
        )}
      </div>

      <dl className="preview-facts">
        <div><dt>{t('preview.members')}</dt><dd>{project.members.map((m) => <span key={m.userId} className="preview-member"><b>{initials(m.name)}</b>{m.name}</span>)}</dd></div>
        {board && board !== 'none' && <div><dt>{t('preview.contents')}</dt><dd>{[t('preview.boxes', { count: board.snapshot.clusters.length }), t('preview.nodes', { count: board.snapshot.nodes.length })].join(', ')}</dd></div>}
        <div><dt>{t('preview.role')}</dt><dd>{t(`share.role.${project.role === 'owner' ? 'editor' : project.role}` as 'share.role.editor')}{project.role === 'owner' ? ` (${t('share.owner')})` : ''}</dd></div>
      </dl>

      <footer>
        <button type="button" className="ui-btn primary" disabled={!board || board === 'none'} onClick={() => board && board !== 'none' && onOpen(board.id)}>{t('preview.open')}</button>
        <span className="preview-hint">{t('preview.hint')}</span>
      </footer>
    </article>
  )
}
