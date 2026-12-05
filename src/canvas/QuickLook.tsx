import { STATUS_COLOR, STATUS_LABEL } from '../theme'
import type { Connection } from '../NodeBrief'
import { Sources } from './Sources'
import type { KanvasApi } from '../shared/api'
import type { ViewNode } from '../types'
import { NodeFieldsEditor } from './NodeFieldsEditor'
import { mediaKindOf, mediaMeta, placeholderPageUrl } from './mediaNode'
import './quick-look.css'

/**
 * The full-size reading view of a node, shown inside an ExpandCard. Read-only:
 * editing and AI shortcuts stay in the node brief. Connections are links that
 * jump to the neighbouring node without leaving the reading view.
 */
export function QuickLook({ node, boxName, connections, blocked, onJump, onOpenBrief, onAskAssistant, fileApi }: {
  node: ViewNode
  fileApi?: Pick<KanvasApi['files'], 'get'>
  boxName?: string
  connections: Connection[]
  blocked?: boolean
  onJump: (id: string) => void
  onOpenBrief: () => void
  /** U2: open the assistant (U11) with this node selected. */
  onAskAssistant?: () => void
}) {
  const status = node.status
  const media = mediaKindOf(node)
  const mediaPage = media ? placeholderPageUrl(media, mediaMeta(media).label) : null
  return (
    <article className="quick-look">
      <header>
        {boxName && <div className="ql-box">{boxName}</div>}
        <h2>{node.title}</h2>
        <div className="ql-meta">
          <span className="chip chip-kind">{node.kind}</span>
          {node.type && <span className="chip">{node.type}</span>}
          {blocked && <span className="chip chip-blocked">Blocked</span>}
          <span className="ql-status"><i style={{ background: STATUS_COLOR[status] }} />{STATUS_LABEL[status]}</span>
        </div>
      </header>
      {mediaPage && (
        <div className="ql-media" style={{ aspectRatio: String(mediaPage.aspect) }}>
          <img src={mediaPage.url} alt={`${mediaMeta(media!).label} — ${node.title}`} draggable={false} />
          <p className="ql-media-note">
            {media === 'link'
              ? 'Add a URL in the brief to open the link here.'
              : `Empty ${mediaMeta(media!).label.toLowerCase()} placeholder. Attach a file to show the real page.`}
          </p>
        </div>
      )}
      {node.takeaway && <p className="ql-takeaway">{node.takeaway}</p>}
      {node.content ? (
        node.content.split(/\n{2,}/).map((para, i) => <p key={i} className="ql-body">{para}</p>)
      ) : (
        <p className="ql-empty">No content yet. Open the brief to add some.</p>
      )}
      <NodeFieldsEditor kind={node.kind} fields={node.fields} canEdit={false} onPatch={() => {}} />
      {node.quiz && (
        <section>
          <h3>Quick check</h3>
          <p className="ql-body">{node.quiz.q}</p>
          <ol className="ql-quiz">
            {node.quiz.options.map((o) => <li key={o}>{o}</li>)}
          </ol>
        </section>
      )}
      {node.sources && node.sources.length > 0 && <Sources api={fileApi} sources={node.sources} />}
      {connections.length > 0 && (
        <section>
          <h3>Connected to</h3>
          <ul className="ql-conn">
            {connections.map((c) => (
              <li key={c.node.id + c.direction}>
                <button type="button" onClick={() => onJump(c.node.id)}>
                  <span aria-hidden>{c.direction === 'in' ? '←' : '→'}</span>
                  <strong>{c.node.title}</strong>
                  <em>{c.label}</em>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer>
        <button type="button" className="btn" onClick={onOpenBrief}>Open brief</button>
        {onAskAssistant && <button type="button" className="btn" onClick={onAskAssistant}>Ask assistant</button>}
        <span className="ql-hint">Space or Esc to close · ← → for the next node</span>
      </footer>
    </article>
  )
}
