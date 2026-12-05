import { useEffect, useState } from 'react'
import { STATUS_COLOR, STATUS_LABEL, STATUS_ORDER, THEME_COLOR } from './theme'
import { Sources } from './canvas/Sources'
import type { KanvasApi } from './shared/api'
import type { MasteryStatus, ViewCluster, ViewNode } from './types'
import type { FieldsPatch } from './shared/ops'
import { NodeFieldsEditor, TASK_STATUS_LABEL } from './canvas/NodeFieldsEditor'
import type { BlockerInfo } from './canvas/blocked'
import { openThreads, threadComments, tokenizeMentions } from './canvas/comments'

export type SpawnKind = 'explain' | 'example' | 'analogy'

export interface Connection {
  node: ViewNode
  label: string
  direction: 'in' | 'out'
}

interface Props {
  /** Save the node's own text; `null` clears a field. */
  onPatchText?: (patch: { takeaway?: string | null; content?: string | null }) => void
  /** Open the assistant with this node selected. */
  onAskAi?: () => void
  node: ViewNode
  /** The node's box; absent for a loose node (one not in any box). */
  cluster?: ViewCluster
  status: MasteryStatus
  layerLabel: string
  connections: Connection[]
  onClose: () => void
  onSetStatus: (s: MasteryStatus) => void
  onSpawn: (kind: SpawnKind, snippet?: string) => void
  /** The file API, so sources can open the file at its page. */
  fileApi?: Pick<KanvasApi['files'], 'get'>
  /** An AI job is running: the shortcut buttons are disabled until it finishes or the brief closes. */
  busy?: boolean
  onAddComment: (text: string) => void
  /** U26: resolve a comment thread (by the root comment's id). */
  onResolveComment?: (id: string) => void
  /** U26: reply to a comment thread (by the root comment's id). */
  onReplyComment?: (parentId: string, text: string) => void
  onFocusNode: (id: string) => void
  /** The viewer may edit the board (false for viewers/commenters). */
  canEdit?: boolean
  /** Apply a shallow fields patch as one update_node op. */
  onPatchFields?: (patch: FieldsPatch) => void
  /** This node is blocked by an unfinished dependency (A3.2). */
  blocked?: boolean
  /** The node's `blocks` predecessors, for the "Blocked by" summary. */
  blockers?: BlockerInfo[]
}

export default function NodeBrief(props: Props) {
  const { node, cluster, status, connections } = props
  const [sel, setSel] = useState<{ text: string; x: number; y: number } | null>(null)
  const [quizPick, setQuizPick] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [replyText, setReplyText] = useState<Record<string, string>>({})

  useEffect(() => {
    setSel(null)
    setQuizPick(null)
    setComment('')
  }, [node.id])

  const onTextMouseUp = () => {
    const s = window.getSelection()
    const text = s?.toString().trim()
    if (!s || !text || s.rangeCount === 0) return setSel(null)
    const r = s.getRangeAt(0).getBoundingClientRect()
    setSel({ text, x: r.left + r.width / 2, y: r.top })
  }

  const spawnFromSelection = (kind: SpawnKind) => {
    if (!sel) return
    props.onSpawn(kind, sel.text)
    window.getSelection()?.removeAllRanges()
    setSel(null)
  }

  const pickQuiz = (i: number) => {
    setQuizPick(i)
    if (node.quiz && i === node.quiz.answer) props.onSetStatus('mastered')
  }

  return (
    <aside className="brief panel" onPointerDown={(e) => e.stopPropagation()}>
      <header className="brief-head">
        <div>
          <div className="brief-cluster" style={cluster ? { color: THEME_COLOR[cluster.theme] } : undefined}>{cluster ? cluster.name : 'Loose node'}</div>
          <h2>{node.title}</h2>
          <span className="chip chip-kind">{node.kind}</span>
          {node.type && <span className="chip">{node.type}</span>}
          {props.blocked && <span className="chip chip-blocked">Blocked</span>}
        </div>
        <button className="icon-btn" onClick={props.onClose} aria-label="Close brief">✕</button>
      </header>

      <div className="brief-body">
        {props.canEdit && props.onPatchText ? (
          <>
            <textarea
              key={`t-${node.id}`}
              className="brief-edit brief-edit-takeaway"
              placeholder="Key takeaway (one line)"
              defaultValue={node.takeaway ?? ''}
              rows={2}
              onBlur={(e) => {
                const v = e.currentTarget.value.trim()
                if (v !== (node.takeaway ?? '')) props.onPatchText!({ takeaway: v || null })
              }}
            />
            <textarea
              key={`c-${node.id}`}
              className="brief-edit brief-edit-content"
              placeholder="Write the content of this node…"
              defaultValue={node.content ?? ''}
              rows={8}
              onBlur={(e) => {
                const v = e.currentTarget.value.trim()
                if (v !== (node.content ?? '')) props.onPatchText!({ content: v || null })
              }}
            />
          </>
        ) : (
          <>
            {node.takeaway && <p className="brief-takeaway">{node.takeaway}</p>}
            {node.content ? (
              <>
                <p className="selectable-text" onMouseUp={onTextMouseUp} onMouseDown={() => setSel(null)}>
                  {node.content}
                </p>
                <p className="muted small">Highlight any phrase above to spawn a targeted node.</p>
              </>
            ) : (
              <p className="muted small">No content yet.</p>
            )}
          </>
        )}
        {props.onAskAi && (
          <button type="button" className="btn brief-ask-ai" onClick={props.onAskAi}>✦ Ask AI about this node</button>
        )}
        {node.sources && node.sources.length > 0 && <Sources api={props.fileApi} sources={node.sources} />}

        <NodeFieldsEditor
          kind={node.kind}
          fields={node.fields}
          canEdit={props.canEdit ?? false}
          onPatch={(patch) => props.onPatchFields?.(patch)}
        />

        {props.blockers && props.blockers.length > 0 && (
          <section>
            <h4>Blocked by</h4>
            <ul className="blocker-list">
              {props.blockers.map((b) => (
                <li key={b.node.id} className={b.satisfied ? 'is-satisfied' : ''}>
                  <button onClick={() => props.onFocusNode(b.node.id)}>
                    <span className="blocker-mark" aria-hidden>{b.satisfied ? '✓' : '⛔'}</span>
                    <span className="blocker-title">{b.node.title}</span>
                    <span className="blocker-status">{b.node.fields?.taskStatus ? TASK_STATUS_LABEL[b.node.fields.taskStatus] : 'No status'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h4>Status <span className="muted">· {props.layerLabel}</span></h4>
          <div className="status-row">
            {STATUS_ORDER.map((s) => (
              <button
                key={s}
                className={`status-btn ${status === s ? 'is-active' : ''}`}
                style={{ ['--c' as string]: STATUS_COLOR[s] }}
                onClick={() => props.onSetStatus(s)}
              >
                <span className="dot" />
                {STATUS_LABEL[s]}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h4>AI shortcuts</h4>
          <div className="shortcut-row">
            <button className="btn" disabled={props.busy} onClick={() => props.onSpawn('explain')}>/explain deeper</button>
            <button className="btn" disabled={props.busy} onClick={() => props.onSpawn('example')}>/real example</button>
            <button className="btn" disabled={props.busy} onClick={() => props.onSpawn('analogy')}>/simple analogy</button>
          </div>
          <p className="muted small">{props.busy ? 'The AI is working on it…' : 'Each answer comes back as a proposal you review on the canvas.'}</p>
        </section>

        {node.quiz && (
          <section>
            <h4>Quick check</h4>
            <p className="quiz-q">{node.quiz.q}</p>
            <div className="quiz-options">
              {node.quiz.options.map((o, i) => {
                const state = quizPick === null ? '' : i === node.quiz!.answer ? 'is-correct' : quizPick === i ? 'is-wrong' : ''
                return (
                  <button key={o} className={`quiz-opt ${state}`} onClick={() => pickQuiz(i)}>{o}</button>
                )
              })}
            </div>
            {quizPick !== null && (
              <p className="small">
                {quizPick === node.quiz.answer ? '✓ Correct. Marked as mastered.' : 'Not quite. The right answer is highlighted.'}
              </p>
            )}
          </section>
        )}

        {connections.length > 0 && (
          <section>
            <h4>Connections</h4>
            <ul className="conn-list">
              {connections.map((c) => (
                <li key={c.node.id + c.direction}>
                  <button onClick={() => props.onFocusNode(c.node.id)}>
                    <span className="conn-dir">{c.direction === 'in' ? '←' : '→'}</span>
                    <span className="conn-title">{c.node.title}</span>
                    <span className="conn-label">{c.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h4>Discussion <span className="muted">· {node.comments.length}</span></h4>
          {openThreads(threadComments(node.comments)).map((thread, ti) => {
            const rootId = thread.root.id
            return (
              <div key={rootId ?? ti} className="comment-thread">
                <div className="comment">
                  <span className="comment-author">{thread.root.author}</span>{' '}
                  <CommentBody text={thread.root.text} />
                  {rootId && props.onResolveComment && (
                    <button type="button" className="comment-resolve" onClick={() => props.onResolveComment!(rootId)}>Resolve</button>
                  )}
                </div>
                {thread.replies.map((r, i) => (
                  <div key={r.id ?? i} className="comment comment-reply">
                    <span className="comment-author">{r.author}</span> <CommentBody text={r.text} />
                  </div>
                ))}
                {rootId && props.onReplyComment && (
                  <form
                    className="comment-form comment-reply-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const text = replyText[rootId]?.trim()
                      if (!text) return
                      props.onReplyComment!(rootId, text)
                      setReplyText((m) => ({ ...m, [rootId]: '' }))
                    }}
                  >
                    <input
                      value={replyText[rootId] ?? ''}
                      onChange={(e) => setReplyText((m) => ({ ...m, [rootId]: e.target.value }))}
                      placeholder="Reply… (use @name to mention)"
                    />
                    <button className="btn" type="submit">Reply</button>
                  </form>
                )}
              </div>
            )
          })}
          <form
            className="comment-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!comment.trim()) return
              props.onAddComment(comment.trim())
              setComment('')
            }}
          >
            <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment… (use @name to mention)" />
            <button className="btn" type="submit">Post</button>
          </form>
        </section>
      </div>

      {sel && (
        <div className="sel-toolbar" style={{ left: sel.x, top: sel.y }} onMouseDown={(e) => e.preventDefault()}>
          <button onClick={() => spawnFromSelection('example')}>+ Example</button>
          <button onClick={() => spawnFromSelection('explain')}>+ Explain</button>
          <button onClick={() => spawnFromSelection('analogy')}>+ Analogy</button>
        </div>
      )}
    </aside>
  )
}

/** U26: render a comment body with @mentions as chips. */
function CommentBody({ text }: { text: string }) {
  return (
    <>
      {tokenizeMentions(text).map((tok, i) =>
        tok.kind === 'mention' ? (
          <span key={i} className="mention">@{tok.value}</span>
        ) : (
          <span key={i}>{tok.value}</span>
        ),
      )}
    </>
  )
}
