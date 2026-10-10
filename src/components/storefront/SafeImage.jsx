import { useState } from 'react'

/**
 * A product photo that removes itself if it fails to load, so its slot shows
 * the same neutral placeholder as a product without a photo (never the
 * browser's broken-image icon). The slot keeps its size either way.
 */
function SafeImage({ src, ...props }) {
  const [failed, setFailed] = useState(null)
  if (failed === src) return null
  return <img src={src} {...props} onError={() => setFailed(src)} />
}

export default SafeImage
