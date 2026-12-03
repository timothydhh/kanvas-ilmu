import { useCallback, useEffect, useReducer, useRef, useState, type FormEvent } from 'react'
import { useT } from '../../i18n/useT'
import type { StringKey } from '../../i18n'
import type { AiErrorCode } from '../../shared/ai'
import { isApiError, type KanvasApi } from '../../shared/api'
import type { OpBatch } from '../../shared/ops'
import type { Id } from '../../shared/types'
import { apiErrorKey } from '../../ui/apiErrorKey'
import { Dialog } from '../../ui/Dialog'
import { buildRequest, consumeStream, initialRun, partialBatch, reduceRun, summarize, validateSource, type AiSource } from './aiRun'
import './ai.css'

type Tab = 'topic' | 'text' | 'url' | 'file'
const STAGES = ['ingest', 'outline', 'connect', 'validate', 'layout'] as const
const TABS: Tab[] = ['topic', 'text', 'url', 'file']

/** Reads a Markdown/text file in the browser; PDFs go to storage first and are referenced by id. */
const isMarkdown = (f: File) => /\.(md|markdown|txt)$/i.test(f.name) || f.type.startsWith('text/')

const errorKey = (code: AiErrorCode | 'client'): StringKey => (code === 'cancelled' || code === 'client' ? 'common.error.generic' : (`ai.error.${code}` as StringKey))

/**
 * Ask the AI to build part of a map (A1.7): pick a source, watch progress, then accept or reject.
 * The AI only ever proposes. `onAccept` receives the proposed batch; the caller applies it.
 */
export function AiPromptDialog({ api, boardId, onAccept, onClose }: {
  api: KanvasApi
  boardId: Id
  /** The user accepted the whole proposal. Apply it as an 'applied' batch with author { type: 'ai' }. */
  onAccept: (batch: OpBatch, jobId: Id) => Promise<void> | void
  onClose: () => void
}) {
  const t = useT()
  const [tab, setTab] = useState<Tab>('topic')
  const [topic, setTopic] = useState('')
  const [text, setText] = useState('')
  const [url, setUrl] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [formError, setFormError] = useState<StringKey | null>(null)
  const [run, dispatch] = useReducer(reduceRun, initialRun)
  const [accepting, setAccepting] = useState(false)
  const abort = useRef<AbortController | null>(null)
  /** The board version this run was based on, for a partial batch after a failure. */
  const runVersion = useRef(0)
  useEffect(() => () => abort.current?.abort(), [])

  const start = useCallback(async (e?: FormEvent) => {
    e?.preventDefault()
    setFormError(null)
    // Sources we can check up front: report problems on the form, not as a failed run.
    let source: AiSource | null = null
    if (tab === 'topic') source = { kind: 'topic', topic }
    else if (tab === 'text') source = { kind: 'text', text }
    else if (tab === 'url') source = { kind: 'url', url }
    else if (!file) return setFormError('ai.error.noFile')
    else if (isMarkdown(file)) source = { kind: 'markdown', markdown: await file.text() }
    if (source) {
      const invalid = validateSource(source)
      if (invalid) return setFormError(invalid)
    }

    dispatch({ type: 'start' })
    const ctrl = new AbortController()
    abort.current = ctrl
    try {
      const board = await api.boards.get(boardId)
      runVersion.current = board.version
      // A PDF is stored first and referenced by id.
      source ??= { kind: 'file', fileId: (await api.files.upload(board.projectId, file!)).id }
      await consumeStream(api.ai.run(buildRequest(source, boardId, board.version), ctrl.signal), dispatch, ctrl.signal)
    } catch (err) {
      dispatch({ type: 'client_error', message: t(isApiError(err) ? apiErrorKey(err) : 'common.error.generic') })
    }
  }, [api, boardId, file, t, tab, text, topic, url])

  const summary = summarize(run.ops)
  const running = run.phase === 'running'
  const canGenerate = tab === 'file' ? !!file : (tab === 'topic' ? topic : tab === 'text' ? text : url).trim() !== ''

  const partial = partialBatch(run, boardId, runVersion.current)
  const acceptPartial = async () => {
    if (!partial) return
    setAccepting(true)
    try { await onAccept(partial, partial.author.id); onClose() } catch (err) { dispatch({ type: 'client_error', message: t(apiErrorKey(err)) }); setAccepting(false) }
  }
  const accept = async () => {
    if (!run.batch || !run.jobId) return
    setAccepting(true)
    try { await onAccept(run.batch, run.jobId); onClose() } catch (err) { dispatch({ type: 'client_error', message: t(apiErrorKey(err)) }); setAccepting(false) }
  }
  const reject = () => {
    if (run.jobId) void api.ai.reportOutcome(run.jobId, { decision: 'rejected', proposedNodes: summary.nodes, acceptedNodes: 0 }).catch(() => {})
    onClose()
  }

  return (
    <Dialog title={t('ai.title')} onClose={() => { abort.current?.abort(); onClose() }}>
      {run.phase === 'idle' && (
        <form onSubmit={(e) => void start(e)} className="ai-form" noValidate>
          <div role="tablist" aria-label={t('ai.source.label')} className="ai-tabs">
            {TABS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setFormError(null) }}>{t(`ai.source.${k}` as StringKey)}</button>
            ))}
          </div>
          {tab === 'topic' && <input autoFocus aria-label={t('ai.source.topic')} value={topic} placeholder={t('ai.topic.placeholder')} onChange={(e) => setTopic(e.target.value)} />}
          {tab === 'text' && <textarea autoFocus aria-label={t('ai.source.text')} rows={7} value={text} placeholder={t('ai.text.placeholder')} onChange={(e) => setText(e.target.value)} />}
          {tab === 'url' && <input autoFocus type="url" aria-label={t('ai.source.url')} value={url} placeholder={t('ai.url.placeholder')} onChange={(e) => setUrl(e.target.value)} />}
          {tab === 'file' && (
            <div>
              <input type="file" aria-label={t('ai.file.choose')} accept=".pdf,.md,.markdown,.txt,application/pdf,text/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <p className="ui-note">{t('ai.file.hint')}</p>
            </div>
          )}
          {formError && <p className="ui-error" role="alert">{t(formError)}</p>}
          <div className="ui-actions">
            <button type="button" className="ui-btn" onClick={onClose}>{t('common.cancel')}</button>
            <button type="submit" className="ui-btn primary" disabled={!canGenerate}>{tab === 'file' && file && isMarkdown(file) ? t('ai.import') : t('ai.generate')}</button>
          </div>
        </form>
      )}

      {running && (
        <div role="status" aria-live="polite">
          <ol className="ai-stages">
            {STAGES.map((s) => {
              const at = run.stage ? STAGES.indexOf(run.stage) : -1
              const i = STAGES.indexOf(s)
              return <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''}>{t(`ai.stage.${s}` as StringKey)}</li>
            })}
          </ol>
          <progress max={1} value={run.fraction} aria-label={t('ai.title')} />
          <div className="ui-actions"><button type="button" className="ui-btn" onClick={() => abort.current?.abort()}>{t('ai.cancel')}</button></div>
        </div>
      )}

      {run.phase === 'done' && (
        <div>
          <h3 className="ui-h3">{t('ai.proposal.title')}</h3>
          <p className="ai-summary">{[t('ai.proposal.boxes', { count: summary.boxes }), t('ai.proposal.nodes', { count: summary.nodes }), t('ai.proposal.links', { count: summary.links })].join(', ')}</p>
          {run.warnings.map((w) => <p key={w} className="ui-note">{t('ai.warning', { message: w })}</p>)}
          <p className="ui-note">{t('ai.proposal.note')}</p>
          <div className="ui-actions">
            <button type="button" className="ui-btn" onClick={reject}>{t('ai.proposal.reject')}</button>
            <button type="button" className="ui-btn primary" disabled={accepting} onClick={() => void accept()}>{t('ai.proposal.accept')}</button>
          </div>
        </div>
      )}

      {run.phase === 'failed' && run.error && (
        <div>
          <p className="ui-error" role="alert">{run.error.code === 'client' ? run.error.message : t(errorKey(run.error.code))}</p>
          {run.ops.length > 0 && <p className="ui-note">{t('ai.proposal.partial', { count: run.ops.length })}</p>}
          <div className="ui-actions">
            <button type="button" className="ui-btn" onClick={onClose}>{t('common.close')}</button>
            {partial && <button type="button" className="ui-btn" disabled={accepting} onClick={() => void acceptPartial()}>{t('ai.proposal.acceptPartial')}</button>}
            {run.error.retryable && <button type="button" className="ui-btn primary" onClick={() => void start()}>{t('common.retry')}</button>}
          </div>
        </div>
      )}
    </Dialog>
  )
}
