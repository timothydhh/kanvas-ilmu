import { useEffect, useReducer, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react'
import { consumeStream } from '../app/ai/aiRun'
import type { AiCitation, AiJobOutcome, AiStreamEvent, AssistantRequest, FactCheck, FriendAction } from '../shared/ai'
import { isApiError, type KanvasApi } from '../shared/api'
import type { OpBatch } from '../shared/ops'
import type { BoardSnapshot, Id } from '../shared/types'
import { canAccept, conversationKey, initialChat, orStop, reduceChat, selectionOf, withoutNodes, type ChatItem } from './chatState'
import './assistant.css'

export interface SelectedNode {
  id: Id
  title: string
}

export interface AssistantWindowProps {
  api: KanvasApi
  boardId: Id
  userId: Id
  onClose: () => void
  /** Shows a proposal on the canvas as ghost cards; with `accept`, adds it to the board straight away. */
  onProposal: (batch: OpBatch, jobId: Id, accept: boolean) => void
  /** What the canvas decided about a proposal, so its card in the chat can say so. */
  decided?: { jobId: Id; outcome: AiJobOutcome }
  /** Nodes selected on the canvas when the window opened. Later changes arrive as `kanvas:selection` events. */
  initialSelection?: SelectedNode[]
}

/** The canvas announces its selection with this event, so the chat can show it as chips. */
export const SELECTION_EVENT = 'kanvas:selection'
/** Friend's navigation (focus, highlight, open a brief) for the canvas to carry out. */
export const FRIEND_ACTION_EVENT = 'kanvas:friend-action'

const ACCEPTS = '.pdf,.pptx,.docx,.md,.markdown,.txt,image/png,image/jpeg,image/webp'
/** PowerPoint decks are read as text per slide; no slide pictures (U24: no PDF conversion on the server). */
const isDeck = (f: File) => /\.pptx$/i.test(f.name)

const storage = {
  get(key: string): string | null {
    try { return localStorage.getItem(key) } catch { return null }
  },
  set(key: string, value: string | null) {
    try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) } catch { /* private mode: history just won't survive a reload */ }
  },
}

const VERDICT: Record<FactCheck['verdict'], { label: string; tone: string }> = {
  supported: { label: 'Checked against your material', tone: 'ok' },
  partly: { label: 'Partly supported', tone: 'warn' },
  unsupported: { label: 'Not supported by your material', tone: 'bad' },
}

/**
 * The AI chat window (U11): one place to ask for maps, explanations, expansions and quizzes. The server
 * picks the job (`ai.assistant`); maps come back as proposals the user accepts, reviews on the board, or discards.
 */
export function AssistantWindow({ api, boardId, userId, onClose, onProposal, decided, initialSelection = [] }: AssistantWindowProps) {
  const key = conversationKey(userId, boardId)
  const [state, dispatch] = useReducer(reduceChat, undefined, () => initialChat(storage.get(key)))
  const conversation = useRef(state.conversationId)
  conversation.current = state.conversationId
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [selected, setSelected] = useState<SelectedNode[]>(initialSelection)
  const [left, setLeft] = useState<Set<Id>>(new Set())
  const [minimised, setMinimised] = useState(false)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const abort = useRef<AbortController | null>(null)
  const snapshot = useRef<BoardSnapshot | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  /** Set once the user sends, so a slow history load doesn't replace the new message. */
  const sent = useRef(false)
  const [fileNames, setFileNames] = useState<Record<Id, string>>({})

  // Stop a running job when the window goes away.
  useEffect(() => () => abort.current?.abort(), [])

  // The chat as it was before a reload.
  useEffect(() => {
    const stored = storage.get(key)
    if (!stored) return
    let live = true
    api.ai.history(boardId, stored).then(
      (h) => { if (live && !sent.current) dispatch({ type: 'history', conversationId: h.conversationId, messages: h.messages }) },
      (err) => {
        // Once the user has sent, the server has started a new conversation, so a stale id's 404 must not forget it.
        if (!live || sent.current || !isApiError(err) || err.code !== 'not_found') return
        storage.set(key, null)
        dispatch({ type: 'forget' })
      },
    )
    return () => { live = false }
  }, [api, boardId, key])

  useEffect(() => {
    const onSelection = (e: Event) => {
      const nodes = (e as CustomEvent<{ nodes?: SelectedNode[] }>).detail?.nodes ?? []
      setSelected(nodes)
      setLeft(new Set())
    }
    window.addEventListener(SELECTION_EVENT, onSelection)
    return () => window.removeEventListener(SELECTION_EVENT, onSelection)
  }, [])

  useEffect(() => {
    if (!decided) return
    const item = state.items.find((it) => it.kind === 'proposal' && it.jobId === decided.jobId)
    if (item) dispatch({ type: 'proposal', id: item.id, status: decided.outcome.decision === 'rejected' ? 'discarded' : 'accepted' })
    // Only a new decision matters, not every change to the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decided])

  // File chips show the file's name, looked up once per file.
  const cited = [...new Set(state.items.flatMap((it) => (it.kind === 'friend' ? (it.sources ?? []).flatMap((s) => (s.kind === 'file' ? [s.fileId] : [])) : [])))]
  const missing = cited.filter((id) => !(id in fileNames)).join('|')
  useEffect(() => {
    if (!missing) return
    let live = true
    for (const id of missing.split('|')) {
      api.files.get(id).then(
        (f) => { if (live) setFileNames((m) => ({ ...m, [id]: f.name })) },
        () => { if (live) setFileNames((m) => ({ ...m, [id]: '' })) },
      )
    }
    return () => { live = false }
  }, [api, missing])

  // Opens the cited file at its page. The tab opens on the click itself, so popup blockers allow it.
  const openFile = (fileId: Id, page?: number) => {
    const tab = window.open('', '_blank')
    if (tab) tab.opener = null
    api.files.get(fileId).then(
      (f) => { if (tab) tab.location.href = page ? `${f.url}#page=${page}` : f.url },
      () => tab?.close(),
    )
  }

  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [state.items, state.activity, minimised])

  useEffect(() => { if (!minimised) input.current?.focus() }, [minimised])

  const scope = selected.filter((n) => !left.has(n.id))

  const applyAction = (action: FriendAction) => {
    // The canvas carries every action out, a graded answer too: its progress store shows the mastery and saves it (Friend FR9).
    window.dispatchEvent(new CustomEvent(FRIEND_ACTION_EVENT, { detail: action }))
  }

  const onEvent = (event: AiStreamEvent) => {
    dispatch({ type: 'event', event })
    if (event.type === 'job' && event.conversationId) storage.set(key, event.conversationId)
    if (event.type === 'action') applyAction(event.action)
  }

  async function send(text: string, attached: File[] = []) {
    const message = text.trim() || (attached.length ? 'Make a map from this.' : '')
    if (!message || state.running) return
    sent.current = true
    const ctrl = new AbortController()
    abort.current = ctrl
    dispatch({ type: 'send', id: `u-${Date.now()}`, text: message, files: attached.map((f) => f.name) })
    setDraft('')
    setFiles([])
    // A chosen quiz answer's button goes away; keep the keys in the chat, not on the canvas.
    input.current?.focus()
    try {
      const board = await orStop(api.boards.get(boardId), ctrl.signal)
      snapshot.current = board.snapshot
      const fileIds: Id[] = []
      // Stop works during an upload too; a file that finishes uploading anyway stays in the project's files.
      for (const f of attached) fileIds.push((await orStop(api.files.upload(board.projectId, f), ctrl.signal)).id)
      const selection = selectionOf(scope.map((n) => n.id))
      const request: AssistantRequest = {
        boardId,
        baseVersion: board.version,
        message,
        conversationId: conversation.current,
        ...(fileIds.length ? { fileIds } : {}),
        ...(selection ? { selection } : {}),
      }
      await consumeStream(api.ai.assistant(request, ctrl.signal), (a) => { if (a.type !== 'start' && a.type !== 'client_error') onEvent(a) }, ctrl.signal)
    } catch (err) {
      if (ctrl.signal.aborted) return dispatch({ type: 'event', event: { type: 'error', code: 'cancelled', message: 'Cancelled', retryable: false } })
      dispatch({ type: 'client_error', text: isApiError(err) ? err.message : "Couldn't send that. Try again." })
    }
  }

  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    void send(draft, files)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e)
  }

  const decide = (item: Extract<ChatItem, { kind: 'proposal' }>, how: 'accept' | 'review' | 'discard') => {
    if (how === 'discard') {
      dispatch({ type: 'proposal', id: item.id, status: 'discarded' })
      void api.ai.reportOutcome(item.jobId, { decision: 'rejected', proposedNodes: item.nodes, acceptedNodes: 0 }).catch(() => {})
      return
    }
    dispatch({ type: 'proposal', id: item.id, status: 'on_board' })
    // Accept keeps what the fact-check couldn't back off the board; Review shows everything (U14).
    if (how === 'accept') onProposal(withoutNodes(item.batch, item.unsupported), item.jobId, true)
    else onProposal(item.batch, item.jobId, false)
  }

  // Dragging by the header moves the window; it stays on screen.
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null)
  const onDragStart = (e: PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    drag.current = { x: e.clientX, y: e.clientY, from: offset }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onDragMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    const maxX = 0
    const minX = -(window.innerWidth - 120)
    const maxY = 0
    const minY = -(window.innerHeight - 120)
    setOffset({ x: Math.min(maxX, Math.max(minX, d.from.x + e.clientX - d.x)), y: Math.min(maxY, Math.max(minY, d.from.y + e.clientY - d.y)) })
  }
  const onDragEnd = () => { drag.current = null }

  const titleOf = (nodeId: Id) => snapshot.current?.nodes.find((n) => n.id === nodeId)?.title ?? 'A node on the board'
  const lastFriend = [...state.items].reverse().find((it) => it.kind === 'friend')

  if (minimised) {
    return (
      <button type="button" className="assistant-pill" onClick={() => setMinimised(false)} aria-label="Open the assistant">
        Assistant{state.running ? <span className="assistant-dot" aria-label="working" /> : null}
      </button>
    )
  }

  return (
    <section className="assistant panel" role="dialog" aria-label="Assistant" style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
      <header className="assistant-head" onPointerDown={onDragStart} onPointerMove={onDragMove} onPointerUp={onDragEnd} onPointerCancel={onDragEnd}>
        <h2>Assistant</h2>
        <button type="button" className="ui-icon-btn" aria-label="Minimise" title="Minimise" onClick={() => setMinimised(true)}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 9h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        <button type="button" className="ui-icon-btn" aria-label="Close" title="Close" onClick={onClose}>×</button>
      </header>

      <div className="assistant-list" ref={list} aria-live="polite">
        {state.items.length === 0 && (
          <div className="assistant-empty">
            <p>Ask about your map, attach lecture notes to map them, or select a node and ask to expand it.</p>
            <div className="assistant-suggest">
              <button type="button" onClick={() => picker.current?.click()}>Map a file</button>
              <button type="button" onClick={() => void send('Quiz me')}>Quiz me</button>
              <button type="button" onClick={() => void send('What should I study next?')}>What next?</button>
            </div>
          </div>
        )}
        {state.items.map((item) => (
          <Item key={item.id} item={item} titleOf={titleOf} fileName={(id) => fileNames[id] || 'Your file'} onOpenFile={openFile} onDecide={decide} onChoose={state.running || item !== lastFriend ? undefined : (label) => void send(label)} />
        ))}
        {state.running && <p className="assistant-activity">{state.activity ?? 'Working'}…</p>}
      </div>

      <form className="assistant-compose" onSubmit={submit}>
        {(scope.length > 0 || files.length > 0) && (
          <div className="assistant-chips">
            {scope.map((n) => (
              <span key={n.id} className="assistant-chip" title="Selected on the board">
                {n.title || 'Untitled'}
                <button type="button" aria-label={`Leave out ${n.title}`} onClick={() => setLeft(new Set([...left, n.id]))}>×</button>
              </span>
            ))}
            {files.map((f, i) => (
              <span key={`${f.name}-${i}`} className="assistant-chip file">
                {f.name}
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button>
              </span>
            ))}
          </div>
        )}
        {files.some(isDeck) && <p className="assistant-hint">Slides are read as text, one slide at a time. To see the slides themselves next to your map, export the deck to PDF and attach that.</p>}
        <div className="assistant-row">
          <button type="button" className="ui-icon-btn" aria-label="Attach a file" title="Attach a file" onClick={() => picker.current?.click()} disabled={state.running}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 4.5 5.8 9.2a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.2-4.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
          <input ref={picker} type="file" accept={ACCEPTS} multiple hidden onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])]); e.target.value = '' }} />
          <textarea
            ref={input}
            rows={1}
            value={draft}
            placeholder={scope.length ? 'Ask about the selected nodes' : 'Ask anything, or attach a file'}
            aria-label="Message"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
          />
          {state.running ? (
            <button type="button" className="assistant-send stop" onClick={() => abort.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" className="assistant-send" disabled={!draft.trim() && !files.length}>Send</button>
          )}
        </div>
      </form>
    </section>
  )
}

function Item({ item, titleOf, fileName, onOpenFile, onDecide, onChoose }: {
  item: ChatItem
  titleOf: (nodeId: Id) => string
  fileName: (fileId: Id) => string
  onOpenFile: (fileId: Id, page?: number) => void
  onDecide: (item: Extract<ChatItem, { kind: 'proposal' }>, how: 'accept' | 'review' | 'discard') => void
  onChoose?: (label: string) => void
}) {
  if (item.kind === 'user') {
    return (
      <div className="assistant-msg user">
        <p>{item.text}</p>
        {item.files && <p className="assistant-files">{item.files.join(', ')}</p>}
      </div>
    )
  }
  if (item.kind === 'note') return <p className={`assistant-note ${item.tone}`}>{item.text}</p>
  if (item.kind === 'proposal') {
    const what = item.nodes ? `${item.nodes} ${item.nodes === 1 ? 'node' : 'nodes'}${item.boxes ? ` in ${item.boxes} ${item.boxes === 1 ? 'box' : 'boxes'}` : ''}` : 'changes'
    const flagged = item.unsupported.length
    return (
      <div className="assistant-proposal">
        <p><strong>Proposed {what}</strong></p>
        {flagged > 0 && (
          <p className="assistant-warn">
            ⚠ {flagged} {flagged === 1 ? 'node is' : 'nodes are'} not supported by your material. Accept leaves {flagged === 1 ? 'it' : 'them'} out; Review shows {flagged === 1 ? 'it' : 'them'} on the board.
          </p>
        )}
        {item.status === 'new' && (
          <div className="assistant-actions">
            <button type="button" className="primary" disabled={!canAccept(item)} onClick={() => onDecide(item, 'accept')}>{flagged ? 'Accept the rest' : 'Accept'}</button>
            <button type="button" onClick={() => onDecide(item, 'review')}>Review</button>
            <button type="button" onClick={() => onDecide(item, 'discard')}>Discard</button>
          </div>
        )}
        {item.status === 'on_board' && <p className="assistant-muted">On the board. Accept or discard it there.</p>}
        {item.status === 'accepted' && <p className="assistant-muted">Added to the board.</p>}
        {item.status === 'discarded' && <p className="assistant-muted">Discarded.</p>}
      </div>
    )
  }
  return (
    <div className="assistant-msg friend">
      <p>{item.text}{item.streaming && <span className="assistant-caret" aria-hidden="true" />}</p>
      {item.check && (
        <p className={`assistant-check ${VERDICT[item.check.verdict].tone}`} title={item.check.note}>
          {item.check.verdict === 'supported' ? '✓' : '⚠'} {VERDICT[item.check.verdict].label}
        </p>
      )}
      {item.sources && <Sources sources={item.sources} titleOf={titleOf} fileName={fileName} onOpenFile={onOpenFile} />}
      {onChoose && item.choices && (
        <div className="assistant-suggest">
          {item.choices.map((c) => <button key={c.id} type="button" onClick={() => onChoose(c.label)}>{c.label}</button>)}
        </div>
      )}
    </div>
  )
}

function Sources({ sources, titleOf, fileName, onOpenFile }: {
  sources: AiCitation[]
  titleOf: (nodeId: Id) => string
  fileName: (fileId: Id) => string
  onOpenFile: (fileId: Id, page?: number) => void
}) {
  if (!sources.length) return <div className="assistant-sources"><span className="assistant-source general">General knowledge</span></div>
  return (
    <div className="assistant-sources">
      {sources.map((s, i) => {
        if (s.kind === 'web') return <a key={i} className="assistant-source" href={s.url} target="_blank" rel="noreferrer" title={s.quote}>{s.title}</a>
        if (s.kind === 'node') {
          const focus = () => window.dispatchEvent(new CustomEvent(FRIEND_ACTION_EVENT, { detail: { kind: 'focus', target: { nodeId: s.nodeId } } satisfies FriendAction }))
          return <button key={i} type="button" className="assistant-source" onClick={focus}>{titleOf(s.nodeId)}</button>
        }
        return (
          <button key={i} type="button" className="assistant-source" title={s.quote} onClick={() => onOpenFile(s.fileId, s.page)}>
            {fileName(s.fileId)}{s.page ? `, p. ${s.page}` : ''}
          </button>
        )
      })}
    </div>
  )
}
