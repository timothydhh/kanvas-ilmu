import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import knotIcon from '../assets/knot-icon.svg'
import { useT } from '../i18n/useT'
import type { StringKey } from '../i18n'
import { useAuth } from '../auth/AuthProvider'
import type { Folder, KanvasApi, Project, Workspace } from '../shared/api'
import type { Id } from '../shared/types'
import { can } from '../settings/permissions'
import { ProjectSettingsDialog } from '../settings/ProjectSettingsDialog'
import { ShareDialog } from '../settings/ShareDialog'
import { apiErrorKey } from '../ui/apiErrorKey'
import { ExpandCard } from '../ui/ExpandCard'
import type { Rect } from '../ui/expandMath'
import { ThemeToggle } from '../ui/ThemeToggle'
import { ContextMenu, useContextMenu, type MenuItem } from '../ui/ContextMenu'
import { MoveDialog, NameDialog, NewProjectDialog } from './dialogs'
import { buildFolderTree, dropZone, folderOptions, folderPath, pinnedProjects, planFolderDrop, recentProjects, upcomingDates, type DropZone, type FolderNode } from './model'
import { ProjectCard, type CardAction } from './ProjectCard'
import { SearchBox } from './SearchBox'
import { useBoardIndex } from './useBoardIndex'
import { ProjectPreview } from './ProjectPreview'
import { applyTemplate, BLANK, TEMPLATES, templateBatch } from './templates'
import { boardTemplateBatch } from './boardTemplate'
import './dashboard.css'
import { navigate } from '../app/router'

type View = { kind: 'folder'; id: Id | null } | { kind: 'archive' } | { kind: 'trash' } | { kind: 'shared' }
type Drag = { type: 'folder' | 'project'; id: Id } | null
type CtxTarget = { kind: 'project'; project: Project } | { kind: 'folder'; folder: Folder } | { kind: 'blank' }
type DialogState =
  | { kind: 'newProject' }
  | { kind: 'newFolder' }
  | { kind: 'rename'; folder: Folder }
  | { kind: 'moveProject'; project: Project }
  | { kind: 'moveFolder'; folder: Folder }
  | { kind: 'settings'; project: Project }
  | { kind: 'share'; project: Project }
  | null

const newId = (prefix: string) => `${prefix}_${globalThis.crypto.randomUUID()}`

export function Dashboard({ api, onOpenBoard }: { api: KanvasApi; onOpenBoard: (boardId: Id, nodeId?: Id) => void }) {
  const t = useT()
  const { session, signOut, busy } = useAuth()
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [view, setView] = useState<View>({ kind: 'folder', id: null })
  const [folders, setFolders] = useState<Folder[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [shared, setShared] = useState<Project[]>([])
  const [extra, setExtra] = useState<{ folders: Folder[]; projects: Project[] }>({ folders: [], projects: [] })
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<StringKey | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [hint, setHint] = useState<{ id: Id | 'root'; zone: DropZone } | null>(null)
  const drag = useRef<Drag>(null)
  const searchable = useMemo(() => [...projects, ...shared], [projects, shared])
  const index = useBoardIndex(api, searchable)
  const [preview, setPreview] = useState<{ projectId: Id; from: Rect | null } | null>(null)
  const ctx = useContextMenu<CtxTarget>()

  const viewKey = view.kind === 'folder' ? 'folder' : view.kind
  const load = useCallback(async () => {
    try {
      const all = await api.workspaces.list()
      const ws = workspace ?? all.find((w) => w.role === 'owner') ?? null
      if (!ws) return
      setWorkspace(ws)
      const include = viewKey === 'archive' ? 'archived' : viewKey === 'trash' ? 'trashed' : undefined
      const [fs, ps, xf, xp, sh] = await Promise.all([
        api.folders.list(ws.id),
        api.projects.list(ws.id),
        include ? api.folders.list(ws.id, include) : [],
        include ? api.projects.list(ws.id, { include }) : [],
        Promise.all(all.filter((w) => w.id !== ws.id).map((w) => api.projects.list(w.id))).then((l) => l.flat()),
      ])
      setShared(sh)
      setFolders(fs)
      setProjects(ps)
      setExtra({ folders: xf, projects: xp })
      setLoaded(true)
    } catch (e) {
      setError(apiErrorKey(e))
      setLoaded(true)
    }
  }, [api, workspace, viewKey])
  useEffect(() => { void load() }, [load])

  /** Run a change, report failures, and refresh. */
  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try { await fn() } catch (e) { setError(apiErrorKey(e)) }
    await load()
  }

  const currentId = view.kind === 'folder' ? view.id : null
  const path = folderPath(folders, currentId)
  const tree = buildFolderTree(folders)
  const subfolders = folders.filter((f) => f.parentId === currentId).sort((a, b) => a.order - b.order)
  const here = projects.filter((p) => p.folderId === currentId)
  const countIn = (id: Id) => projects.filter((p) => p.folderId === id).length + folders.filter((f) => f.parentId === id).length

  // ---- drag and drop
  const startDrag = (type: 'folder' | 'project', id: Id) => () => { drag.current = { type, id } }
  const endDrag = () => { drag.current = null; setHint(null) }

  const dropOnFolder = (targetId: Id | null, zone: DropZone) => {
    const d = drag.current
    endDrag()
    if (!d) return
    if (d.type === 'project') {
      void act(() => api.projects.update(d.id, { folderId: targetId }))
    } else if (targetId === null) {
      const top = folders.filter((f) => f.parentId === null && f.id !== d.id)
      void act(() => api.folders.update(d.id, { parentId: null, order: Math.max(-1, ...top.map((f) => f.order)) + 1 }))
    } else {
      const plan = planFolderDrop(folders, d.id, targetId, zone)
      if (plan?.length) void act(async () => { for (const u of plan) await api.folders.update(u.id, { parentId: u.parentId, order: u.order }) })
    }
  }
  const over = (id: Id | 'root', allowZones: boolean) => (e: DragEvent<HTMLElement>) => {
    if (!drag.current) return
    e.preventDefault()
    const r = e.currentTarget.getBoundingClientRect()
    const zone: DropZone = allowZones && drag.current.type === 'folder' ? dropZone(e.clientY - r.top, r.height) : 'inside'
    setHint((h) => (h?.id === id && h.zone === zone ? h : { id, zone }))
  }

  // ---- rows
  const renderNode = (n: FolderNode) => (
    <li key={n.folder.id}>
      <div
        className={`nav-row${view.kind === 'folder' && view.id === n.folder.id ? ' active' : ''}${hint?.id === n.folder.id ? ` drop-${hint.zone}` : ''}`}
        style={{ paddingLeft: 10 + n.depth * 14 }}
        draggable
        onDragStart={startDrag('folder', n.folder.id)}
        onDragEnd={endDrag}
        onDragOver={over(n.folder.id, true)}
        onDragLeave={() => setHint(null)}
        onDrop={(e) => { e.preventDefault(); dropOnFolder(n.folder.id, hint?.id === n.folder.id ? hint.zone : 'inside') }}
        onContextMenu={ctx.onContextMenu({ kind: 'folder', folder: n.folder })}
        onKeyDown={ctx.onKeyDown({ kind: 'folder', folder: n.folder })}
      >
        <button type="button" onClick={() => setView({ kind: 'folder', id: n.folder.id })}>📁 {n.folder.name}</button>
      </div>
      {n.children.length > 0 && <ul>{n.children.map(renderNode)}</ul>}
    </li>
  )

  /** Grow the preview out of the project's card, like Quick Look. */
  const openPreview = (p: Project) => {
    const r = document.querySelector(`[data-project-id="${CSS.escape(p.id)}"]`)?.getBoundingClientRect()
    setPreview({ projectId: p.id, from: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null })
  }

  const duplicateAsTemplate = async (p: Project) => {
    if (!workspace || !session) return
    await act(async () => {
      const [src] = await api.boards.list(p.id)
      if (!src) return
      const snapshot = (await api.boards.get(src.id)).snapshot
      const copy = await api.projects.create({ workspaceId: workspace.id, folderId: currentId, name: t('dashboard.project.templateCopyName', { name: p.name }), type: p.type })
      const [dest] = await api.boards.list(copy.id)
      if (!dest) return
      // Same submitOps path as the built-in templates; open even if seeding fails.
      await applyTemplate(api, boardTemplateBatch(snapshot, dest.id, session.user.id, newId))
      onOpenBoard(dest.id)
    })
  }

  const projectActions = (p: Project): CardAction[] => {
    const out: CardAction[] = []
    if (view.kind === 'folder' || view.kind === 'shared') {
      out.push({ label: t('preview.menu'), run: () => openPreview(p) })
      if (can(p.role, 'edit')) out.push({ label: p.pinned ? t('dashboard.project.unpin') : t('dashboard.project.pin'), run: () => void act(() => api.projects.update(p.id, { pinned: !p.pinned })) })
      if (can(p.role, 'edit') && view.kind === 'folder') out.push({ label: t('dashboard.project.move'), run: () => setDialog({ kind: 'moveProject', project: p }) })
      if (workspace) out.push({ label: t('dashboard.project.saveAsTemplate'), run: () => void duplicateAsTemplate(p) })
      out.push({ label: t('dashboard.project.settings'), run: () => setDialog({ kind: 'settings', project: p }) })
      out.push({ label: t('dashboard.project.share'), run: () => setDialog({ kind: 'share', project: p }) })
      if (can(p.role, 'manage')) {
        out.push({ label: t('dashboard.project.archive'), run: () => void act(() => api.projects.archive(p.id)) })
        out.push({ label: t('dashboard.project.trash'), danger: true, run: () => void act(() => api.projects.trash(p.id)) })
      }
    } else if (can(p.role, 'manage')) {
      out.push({ label: t('common.restore'), run: () => void act(() => api.projects.restore(p.id)) })
    }
    return out
  }

  const onRoot = view.kind === 'folder' && view.id === null
  const pinned = pinnedProjects(projects)
  const recent = recentProjects(projects, 4, pinned)
  const upcoming = upcomingDates(projects, Date.now())
  const openProject = async (p: Project) => {
    const [b] = await api.boards.list(p.id)
    if (b) onOpenBoard(b.id)
  }
  const when = (days: number) =>
    days < 0 ? t('dashboard.today.when.overdue', { count: -days }) : days === 0 ? t('dashboard.today.when.today') : days === 1 ? t('dashboard.today.when.tomorrow') : t('dashboard.today.when.inDays', { count: days })
  const card = (p: Project, key = p.id) => (
    <ProjectCard key={key} api={api} project={p} draggable={view.kind === 'folder' && can(p.role, 'edit')} actions={projectActions(p)} onOpen={onOpenBoard} onDragStart={startDrag('project', p.id)} onDragEnd={endDrag} onContextMenu={ctx.onContextMenu({ kind: 'project', project: p })} onKeyDown={ctx.onKeyDown({ kind: 'project', project: p })} />
  )
  const folderMenu = (f: Folder): MenuItem[] => {
    if (view.kind !== 'folder') return [{ id: 'restore', label: t('common.restore'), onSelect: () => void act(() => api.folders.restore(f.id)) }]
    const leave = () => { if (currentId === f.id) setView({ kind: 'folder', id: f.parentId }) }
    return [
      { id: 'open', label: t('dashboard.menu.open'), onSelect: () => setView({ kind: 'folder', id: f.id }) },
      { id: 'rename', label: t('dashboard.folder.rename'), onSelect: () => setDialog({ kind: 'rename', folder: f }) },
      { id: 'move', label: t('dashboard.folder.move'), onSelect: () => setDialog({ kind: 'moveFolder', folder: f }) },
      { id: 'archive', label: t('dashboard.folder.archive'), separatorBefore: true, onSelect: () => void act(async () => { await api.folders.archive(f.id); leave() }) },
      { id: 'trash', label: t('dashboard.folder.trash'), danger: true, onSelect: () => void act(async () => { await api.folders.trash(f.id); leave() }) },
    ]
  }
  const menuItems = (target: CtxTarget): MenuItem[] => {
    if (target.kind === 'folder') return folderMenu(target.folder)
    if (target.kind === 'blank') {
      return [
        { id: 'new-project', label: t('dashboard.newProject'), onSelect: () => setDialog({ kind: 'newProject' }) },
        { id: 'new-folder', label: t('dashboard.newFolder'), onSelect: () => setDialog({ kind: 'newFolder' }) },
      ]
    }
    const p = target.project
    const acts = projectActions(p).map((a, i): MenuItem => ({ id: `a${i}`, label: a.label, danger: a.danger, onSelect: a.run, separatorBefore: !!a.danger || a.label === t('dashboard.project.archive') }))
    const active = view.kind === 'folder' || view.kind === 'shared' // no opening archived or trashed projects
    return [...(active ? [{ id: 'open', label: t('dashboard.menu.open'), onSelect: () => void openProject(p) }] : []), ...acts]
  }

  const shownProjects = view.kind === 'folder' ? here : view.kind === 'shared' ? shared : extra.projects
  const shownFolders = view.kind === 'folder' ? subfolders : view.kind === 'shared' ? [] : extra.folders
  const empty = loaded && !shownProjects.length && !shownFolders.length

  return (
    <div className="dash">
      <aside className="dash-side">
        <div className="brand"><img className="brand-logo" src={knotIcon} alt="" /><span>KNOT</span></div>
        <nav aria-label={t('dashboard.nav.label')}>
          <div
            className={`nav-row${view.kind === 'folder' && view.id === null ? ' active' : ''}${hint?.id === 'root' ? ' drop-inside' : ''}`}
            onDragOver={over('root', false)}
            onDragLeave={() => setHint(null)}
            onDrop={(e) => { e.preventDefault(); dropOnFolder(null, 'inside') }}
          >
            <button type="button" onClick={() => setView({ kind: 'folder', id: null })}>🗂 {t('dashboard.nav.all')}</button>
          </div>
          <ul>{tree.map(renderNode)}</ul>
          <div className="nav-sep" />
          {shared.length > 0 && (
            <div className={`nav-row${view.kind === 'shared' ? ' active' : ''}`}><button type="button" onClick={() => setView({ kind: 'shared' })}>👥 {t('dashboard.nav.shared')}</button></div>
          )}
          <div className={`nav-row${view.kind === 'archive' ? ' active' : ''}`}><button type="button" onClick={() => setView({ kind: 'archive' })}>🗄 {t('dashboard.nav.archive')}</button></div>
          <div className={`nav-row${view.kind === 'trash' ? ' active' : ''}`}><button type="button" onClick={() => setView({ kind: 'trash' })}>🗑 {t('dashboard.nav.trash')}</button></div>
        </nav>
        <p className="nav-hint">{t('dashboard.folder.dropHint')}</p>
        <div className="side-foot">
          <ThemeToggle />
          <button type="button" className="ui-btn" title={t('profile.open')} onClick={() => navigate('/profile')}>{session?.user.email}</button>
          <button type="button" className="ui-btn" disabled={busy} onClick={() => void signOut()}>{t('auth.signOut')}</button>
        </div>
      </aside>

      <main className="dash-main" onContextMenu={view.kind === 'folder' ? ctx.onContextMenu({ kind: 'blank' }) : undefined}>
        <header className="dash-head">
          <div>
            <h1>
              {view.kind === 'archive' ? t('dashboard.nav.archive') : view.kind === 'trash' ? t('dashboard.nav.trash') : view.kind === 'shared' ? t('dashboard.nav.shared') : path.length ? path[path.length - 1].name : t('dashboard.title')}
            </h1>
            {view.kind === 'folder' && path.length > 0 && (
              <nav className="crumbs" aria-label={t('dashboard.breadcrumb.label')}>
                <button type="button" onClick={() => setView({ kind: 'folder', id: null })}>{t('dashboard.nav.all')}</button>
                {path.slice(0, -1).map((f) => (
                  <span key={f.id}> / <button type="button" onClick={() => setView({ kind: 'folder', id: f.id })}>{f.name}</button></span>
                ))}
              </nav>
            )}
            {loaded && <p className="count">{t('dashboard.projectCount', { count: shownProjects.length })}</p>}
          </div>
          <SearchBox docs={index.docs} loading={index.loading} onFirstUse={() => void index.ensure()} onPick={onOpenBoard} />
          {view.kind === 'folder' && (
            <div className="head-actions">
              {currentId && (
                <>
                  <button type="button" className="ui-btn" onClick={() => setDialog({ kind: 'rename', folder: path[path.length - 1] })}>{t('dashboard.folder.rename')}</button>
                  <button type="button" className="ui-btn" onClick={() => setDialog({ kind: 'moveFolder', folder: path[path.length - 1] })}>{t('dashboard.folder.move')}</button>
                  <button type="button" className="ui-btn" onClick={() => void act(async () => { await api.folders.archive(currentId); setView({ kind: 'folder', id: path[path.length - 1].parentId }) })}>{t('dashboard.folder.archive')}</button>
                  <button type="button" className="ui-btn" onClick={() => void act(async () => { await api.folders.trash(currentId); setView({ kind: 'folder', id: path[path.length - 1].parentId }) })}>{t('dashboard.folder.trash')}</button>
                </>
              )}
              <button type="button" className="ui-btn" onClick={() => setDialog({ kind: 'newFolder' })}>{t('dashboard.newFolder')}</button>
              <button type="button" className="ui-btn primary" onClick={() => setDialog({ kind: 'newProject' })}>{t('dashboard.newProject')}</button>
            </div>
          )}
        </header>

        {error && (
          <div className="banner" role="alert">
            <span>{t(error)}</span>
            <button type="button" className="ui-icon-btn" aria-label={t('common.dismiss')} onClick={() => setError(null)}>×</button>
          </div>
        )}

        {!loaded && <p className="loading" role="status">{t('common.loading')}</p>}
        {empty && <p className="empty">{t(view.kind === 'archive' ? 'dashboard.empty.archive' : view.kind === 'trash' ? 'dashboard.empty.trash' : view.kind === 'shared' ? 'dashboard.empty.shared' : 'dashboard.empty')}</p>}

        {onRoot && loaded && (
          <>
            <section className="section" aria-labelledby="sec-today">
              <h2 id="sec-today">{t('dashboard.section.today')}</h2>
              {upcoming.length ? (
                <ul className="today">
                  {upcoming.slice(0, 5).map((u) => (
                    <li key={`${u.project.id}-${u.kind}`}>
                      <button type="button" onClick={() => void openProject(u.project)}>
                        <span>{t(u.kind === 'exam' ? 'dashboard.today.exam' : 'dashboard.today.deadline', { name: u.project.name })}</span>
                        <span className={u.days < 0 ? 'when late' : 'when'}>{when(u.days)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="today-empty">{t('dashboard.today.empty')}</p>
              )}
            </section>
            {pinned.length > 0 && (
              <section className="section" aria-labelledby="sec-pinned">
                <h2 id="sec-pinned">{t('dashboard.section.pinned')}</h2>
                <div className="grid">{pinned.map((p) => card(p, `pin-${p.id}`))}</div>
              </section>
            )}
            {recent.length > 0 && (
              <section className="section" aria-labelledby="sec-recent">
                <h2 id="sec-recent">{t('dashboard.section.recent')}</h2>
                <div className="grid">{recent.map((p) => card(p, `rec-${p.id}`))}</div>
              </section>
            )}
          </>
        )}

        {onRoot && loaded && (pinned.length > 0 || recent.length > 0) && <h2 className="all-h">{t('dashboard.section.all')}</h2>}
        <div className="grid">
          {shownFolders.map((f) => (
            <div
              key={f.id}
              className={`folder-tile${hint?.id === f.id ? ' drop-inside' : ''}`}
              onDragOver={view.kind === 'folder' ? over(f.id, false) : undefined}
              onDragLeave={() => setHint(null)}
              onDrop={(e) => { e.preventDefault(); dropOnFolder(f.id, 'inside') }}
              onContextMenu={ctx.onContextMenu({ kind: 'folder', folder: f })}
              onKeyDown={ctx.onKeyDown({ kind: 'folder', folder: f })}
            >
              <button type="button" onClick={() => view.kind === 'folder' && setView({ kind: 'folder', id: f.id })}>
                <span>📁 {f.name}</span>
                <small>{t('dashboard.folder.itemCount', { count: countIn(f.id) })}</small>
              </button>
              {view.kind !== 'folder' && <button type="button" className="ui-btn" onClick={() => void act(() => api.folders.restore(f.id))}>{t('common.restore')}</button>}
            </div>
          ))}
          {shownProjects.map((p) => card(p))}
        </div>
      </main>

      {preview && (() => {
        const i = shownProjects.findIndex((p) => p.id === preview.projectId)
        const current = shownProjects[i]
        if (!current) return null
        return (
          <ExpandCard
            key={current.id}
            from={preview.from}
            label={current.name}
            onClose={() => setPreview(null)}
            returnFocus={() => document.querySelector<HTMLElement>(`[data-project-id="${CSS.escape(current.id)}"] .card-main`)}
            onPrev={i > 0 ? () => openPreview(shownProjects[i - 1]) : undefined}
            onNext={i < shownProjects.length - 1 ? () => openPreview(shownProjects[i + 1]) : undefined}
          >
            <ProjectPreview api={api} project={current} onOpen={(boardId) => { setPreview(null); onOpenBoard(boardId) }} />
          </ExpandCard>
        )
      })()}
      {ctx.menu && <ContextMenu x={ctx.menu.x} y={ctx.menu.y} label={t('dashboard.menu.label')} items={menuItems(ctx.menu.target)} onClose={ctx.close} />}

      {dialog?.kind === 'newProject' && workspace && (
        <NewProjectDialog
          onClose={() => setDialog(null)}
          onSubmit={(input, templateId) => {
            setDialog(null)
            void act(async () => {
              const p = await api.projects.create({ workspaceId: workspace.id, folderId: currentId, ...input })
              const [b] = await api.boards.list(p.id)
              if (!b) return
              const tpl = templateId === BLANK ? null : TEMPLATES.find((x) => x.id === templateId)
              // Open the board even if the template could not be saved: an empty board beats a stuck dialog.
              if (tpl && session) await applyTemplate(api, templateBatch(tpl, b.id, session.user.id, newId, t))
              onOpenBoard(b.id)
            })
          }}
        />
      )}
      {dialog?.kind === 'newFolder' && workspace && (
        <NameDialog
          title={t('dashboard.dialog.newFolder')}
          submitLabel={t('common.create')}
          onClose={() => setDialog(null)}
          onSubmit={(name) => { setDialog(null); void act(() => api.folders.create({ workspaceId: workspace.id, parentId: currentId, name })) }}
        />
      )}
      {dialog?.kind === 'moveProject' && (
        <MoveDialog
          title={t('dashboard.dialog.move', { name: dialog.project.name })}
          options={folderOptions(folders, t('dashboard.dialog.moveTop'))}
          current={dialog.project.folderId}
          onClose={() => setDialog(null)}
          onPick={(target) => { const id = dialog.project.id; setDialog(null); void act(() => api.projects.update(id, { folderId: target })) }}
        />
      )}
      {dialog?.kind === 'moveFolder' && (
        <MoveDialog
          title={t('dashboard.dialog.move', { name: dialog.folder.name })}
          options={folderOptions(folders, t('dashboard.dialog.moveTop'), dialog.folder.id)}
          current={dialog.folder.parentId}
          onClose={() => setDialog(null)}
          onPick={(target) => {
            const f = dialog.folder
            setDialog(null)
            const siblings = folders.filter((k) => k.parentId === target && k.id !== f.id)
            void act(async () => {
              await api.folders.update(f.id, { parentId: target, order: Math.max(-1, ...siblings.map((k) => k.order)) + 1 })
              if (currentId === f.id) setView({ kind: 'folder', id: target })
            })
          }}
        />
      )}
      {dialog?.kind === 'settings' && (
        <ProjectSettingsDialog api={api} project={dialog.project} onClose={() => setDialog(null)} onSaved={() => void load()} />
      )}
      {dialog?.kind === 'share' && (
        <ShareDialog api={api} project={dialog.project} onClose={() => setDialog(null)} onChanged={() => void load()} />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={t('dashboard.dialog.renameFolder')}
          initial={dialog.folder.name}
          submitLabel={t('common.rename')}
          onClose={() => setDialog(null)}
          onSubmit={(name) => { const id = dialog.folder.id; setDialog(null); void act(() => api.folders.update(id, { name })) }}
        />
      )}
    </div>
  )
}
