interface Props {
  scale: number
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
}

export default function ZoomControls({ scale, onZoomIn, onZoomOut, onFit }: Props) {
  return (
    <div className="zoom panel">
      <button type="button" onClick={onZoomOut} aria-label="Zoom out">−</button>
      <span className="zoom-value">{Math.round(scale * 100)}%</span>
      <button type="button" onClick={onZoomIn} aria-label="Zoom in">+</button>
      <button type="button" className="zoom-fit" onClick={onFit}>Fit</button>
    </div>
  )
}
