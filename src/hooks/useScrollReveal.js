import { useEffect, useRef } from 'react'
import { useNavigationType } from 'react-router-dom'

export function useScrollReveal(enabled = true, { revealOnPop = false, threshold = 0.08 } = {}) {
  const ref = useRef(null)
  const navigationType = useNavigationType()

  useEffect(() => {
    const element = ref.current
    if (!enabled || (!revealOnPop && navigationType === 'POP') || !element || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        element.classList.remove('is-pending')
        element.classList.add('is-revealed')
        observer.unobserve(element)
      } else element.classList.add('is-pending')
    }, { threshold, rootMargin: '0px 0px -48px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, navigationType, revealOnPop, threshold])

  return ref
}
