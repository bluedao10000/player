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

const placeholder = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="#172139"/><path fill="#83cdfd" d="M51 59l59-25-40 31 1 18z"/><path fill="#ff93bc" d="M71 66l39-32-14 52z"/></svg>'
)

export function ViewportImage({
  src, srcSet, loading = 'lazy', decoding = 'async', onError, ...props
}: ComponentPropsWithoutRef<'img'>) {
  const { ref, visible } = useImageVisibility(loading === 'lazy')
  const [failure, setFailure] = useState<{ src: string; terminal: boolean }>()
  const failed = failure && failure.src === src ? failure : undefined
  // The bare /i/ URL bypasses the R2 resize redirect. Never modify signed URLs.
  const variants = failed ? undefined : srcSet
  return <img {...props} ref={ref} loading={loading} decoding={decoding}
    data-artwork-state={failed?.terminal ? 'placeholder' : failed ? 'original' : 'primary'}
    srcSet={visible ? variants : undefined} src={visible ? (failed?.terminal ? placeholder : src) : undefined}
    onError={event => {
      if (!src || failed?.terminal) return
      setFailure({ src, terminal: !variants })
      if (!variants) onError?.(event)
    }} />
}
