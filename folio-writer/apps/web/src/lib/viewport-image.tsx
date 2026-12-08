import { useCallback, useState, type ComponentPropsWithoutRef } from 'react'

const reveal = new WeakMap<Element, () => void>()
let observer: IntersectionObserver | undefined

export function useImageVisibility(deferred: boolean) {
  const [entered, setEntered] = useState(false)
  const ref = useCallback((image: HTMLImageElement | null) => {
    if (!deferred || entered || !image) return
    if (typeof IntersectionObserver === 'undefined') {
      setEntered(true)
      return
    }
    observer ??= new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) reveal.get(target)?.()
      }
    })
    const viewport = observer
    reveal.set(image, () => {
      viewport.unobserve(image)
      reveal.delete(image)
      setEntered(true)
    })
    viewport.observe(image)
    return () => {
      viewport.unobserve(image)
      reveal.delete(image)
    }
  }, [deferred, entered])
  return { ref, visible: !deferred || entered }
}

export function ViewportImage({
  src, srcSet, loading = 'lazy', decoding = 'async', ...props
}: ComponentPropsWithoutRef<'img'>) {
  const { ref, visible } = useImageVisibility(loading === 'lazy')
  return <img {...props} ref={ref} loading={loading} decoding={decoding}
    srcSet={visible ? srcSet : undefined} src={visible ? src : undefined} />
}
