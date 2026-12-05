import { useCallback, useEffect, useState } from 'react'
import { loadNodeImages, saveNodeImages } from './nodeImages'

/** Per-board local images for media nodes (nodeId -> data URL), persisted to localStorage. */
export function useNodeImages(boardId: string) {
  const [images, setImages] = useState<Record<string, string>>(() => loadNodeImages(boardId))

  useEffect(() => { setImages(loadNodeImages(boardId)) }, [boardId])
  useEffect(() => { saveNodeImages(boardId, images) }, [boardId, images])

  const setNodeImage = useCallback((nodeId: string, dataUrl: string) => {
    setImages((m) => ({ ...m, [nodeId]: dataUrl }))
  }, [])
  const clearNodeImage = useCallback((nodeId: string) => {
    setImages((m) => { const { [nodeId]: _drop, ...rest } = m; return rest })
  }, [])

  return { images, setNodeImage, clearNodeImage }
}
