import { useEffect, useState } from 'react'
import { useT } from '../i18n/useT'
import type { KanvasApi, Project } from '../shared/api'
import type { BoardSnapshot, Id } from '../shared/types'
import { initials, needsSnapshot, relativeTime, thumbnail } from './model'
import { boardPath } from '../app/router'

const THEME_FILL: Record<string, string> = { emerald: '#34d399', amber: '#fbbf24', indigo: '#818cf8', teal: '#2dd4bf' }

export interface CardAction {
  label: string
  run: () => void
  /** Shown in red (destructive). */
  danger?: boolean
}

function Thumbnail({ snapshot, url, onImageError }: { snapshot: BoardSnapshot | null; url?: string; onImageError: () => void }) {
  const t = useT()
  const th = snapshot ? thumbnail(snapshot) : null
  if (url) {
    return (
      <div className="card-thumb">
        <img src={url} alt="" loading="lazy" onError={onImageError} />
      </div>
    )
  }
  return (
    <div className="card-thumb">
      {th && (th.boxes.length || th.dots.length) ? (
        <svg viewBox={`0 0 ${th.width} ${th.height}`} aria-hidden="true">
          {th.boxes.map((b, i) => (
            <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx={4} fill={THEME_FILL[b.theme] ?? '#94a3b8'} fillOpacity={0.14} stroke={THEME_FILL[b.theme] ?? '#94a3b8'} strokeOpacity={0.5} />
          ))}
          {th.dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={2.2} fill="#e7ebf5" fillOpacity={0.85} />)}
        </svg>
      ) : (
        snapshot && <span>{t('dashboard.project.empty')}</span>
      )}
    </div>
  )
}

function ago(t: ReturnType<typeof useT>, iso: string) {
  const r = relativeTime(iso, Date.now())
  if (r.unit === 'now') return t('dashboard.time.now')
  if (r.unit === 'date') return new Date(iso).toLocaleDateString()
  return t(`dashboard.time.${r.unit}` as 'dashboard.time.day', { count: r.count })
}

export function ProjectCard({ api, project, actions, draggable, onOpen, onDragStart, onDragEnd, onContextMenu, onKeyDown }: {
  api: KanvasApi
  project: Project
  actions: CardAction[]
  draggable?: boolean
  onOpen: (boardId: Id) => void
  onDragStart?: () => void
  onDragEnd?: () => void
  /** Right-click on the card (see `useContextMenu`). */
  onContextMenu?: (e: React.MouseEvent) => void
  onKeyDown?: (e: React.KeyboardEvent) => void
}) {
  const t = useT()
  const [board, setBoard] = useState<{ id: Id; snapshot: BoardSnapshot } | null>(null)
  const [menu, setMenu] = useState(false)
  /** The server thumbnail that failed to load, if any: then we draw our own from the board. */
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const wantSnapshot = needsSnapshot(project.thumbnailUrl, failedUrl)
  const serverThumb = wantSnapshot ? undefined : project.thumbnailUrl

  useEffect(() => {
    if (!wantSnapshot) return // the server drew it: no board fetch per card
    let live = true
    api.boards.list(project.id)
      .then((bs) => (bs[0] ? api.boards.get(bs[0].id) : null))
      .then((b) => live && b && setBoard({ id: b.id, snapshot: b.snapshot }))
      .catch(() => {}) // the thumbnail is decoration; the card still works without it
    return () => { live = false }
  }, [api, project.id, project.updatedAt, wantSnapshot])

  const open = async (e?: { metaKey?: boolean; ctrlKey?: boolean }) => {
    // U10: ⌘/Ctrl-click opens the project's board in a new browser tab.
    const newTab = !!(e && (e.metaKey || e.ctrlKey))
    const id = board?.id ?? (await api.boards.list(project.id))[0]?.id
    if (!id) return
    if (newTab) window.open(boardPath(id), '_blank', 'noopener')
    else onOpen(id)
  }
  const percent = Math.round(project.progress * 100)
  const members = project.members.map((m) => m.name)

  return (
    <article className="card" data-project-id={project.id} draggable={draggable} onDragStart={(e) => { e.dataTransfer.setData('text/plain', project.id); onDragStart?.() }} onDragEnd={onDragEnd} onContextMenu={onContextMenu} onKeyDown={onKeyDown}>
      <button type="button" className="card-main" title={t('dashboard.project.open', { name: project.name })} aria-label={t('dashboard.project.open', { name: project.name })} onClick={(e) => void open(e)}>
        <Thumbnail snapshot={board?.snapshot ?? null} url={serverThumb} onImageError={() => setFailedUrl(project.thumbnailUrl ?? null)} />
        <div className="card-info">
          <h3>{project.pinned && <span title={t('dashboard.project.pinned')}>📌 </span>}{project.name}</h3>
          <div className="card-meta">
            <span className="proj-chip">{project.type === 'study' ? t('dashboard.project.study') : t('dashboard.project.work')}</span>
            <span>{t(project.type === 'study' ? 'dashboard.project.covered' : 'dashboard.project.done', { percent })}</span>
          </div>
          <div className="progress" role="presentation"><i style={{ width: `${percent}%` }} /></div>
          <div className="card-foot">
            <span>{t('dashboard.time.edited', { when: ago(t, project.updatedAt) })}</span>
            <span className="avatars" title={t('dashboard.project.members', { names: members.join(', ') })}>
              {project.members.slice(0, 3).map((m) => <b key={m.userId}>{initials(m.name)}</b>)}
              {project.members.length > 3 && <b>+{project.members.length - 3}</b>}
            </span>
          </div>
        </div>
      </button>
      {actions.length > 0 && (
        <div className="card-menu">
          <button type="button" className="ui-icon-btn" aria-label={t('dashboard.project.menu')} aria-expanded={menu} onClick={() => setMenu((v) => !v)}>⋯</button>
          {menu && (
            <ul role="menu" onMouseLeave={() => setMenu(false)}>
              {actions.map((a) => (
                <li key={a.label} role="none">
                  <button type="button" role="menuitem" className={a.danger ? 'danger' : undefined} onClick={() => { setMenu(false); a.run() }}>{a.label}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  )
}
