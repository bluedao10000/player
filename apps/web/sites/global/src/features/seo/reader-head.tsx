import { HeadContent, useRouterState } from '@tanstack/react-router'

const alternateProperty = 'og:locale:alternate'

export function ReaderHead() {
  const matches = useRouterState({ select: state => state.matches })
  let alternates: string[] = []
  for (const match of matches) {
    const values = (match.meta ?? []).flatMap(meta =>
      meta?.property === alternateProperty && typeof meta.content === 'string' ? [meta.content] : [])
    if (values.length) alternates = values
    if (match.status !== 'success') break
  }

  // HeadContent deduplicates by property and emits the last value. React
  // hoists these earlier values into the document head as individual tags.
  return <>
    {alternates.slice(0, -1).map(content => <meta key={content} property={alternateProperty} content={content} />)}
    <HeadContent />
  </>
}
