import { Dialog } from '../ui/Dialog'
import { Sources } from './Sources'
import type { KanvasApi } from '../shared/api'
import type { SourceRef } from '../shared/types'

type FileApi = Pick<KanvasApi['files'], 'get'>

/**
 * The right-click → "Sources" view (U12). Shows where a node's (or a box's
 * combined) content came from, each link opening the file at its page. When
 * there are no sources yet, it says so rather than an empty box.
 */
export function SourcesPopup({ title, sources, api, onClose }: {
  title: string
  sources: readonly SourceRef[]
  api?: FileApi
  onClose: () => void
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      {sources.length > 0 ? (
        <Sources api={api} sources={sources} label="" />
      ) : (
        <p className="muted small">No sources yet. Sources appear here once AI grounds this content in your files.</p>
      )}
    </Dialog>
  )
}
