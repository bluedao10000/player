// Gin returns 201 only for a newly accepted production reader event.
// The optional operational copy contains counters, never reader or session identifiers.
export function copyCounter(body: string) {
  const origin = process.env.FOLIO_UMAMI_ORIGIN
  const website = process.env.FOLIO_UMAMI_WEBSITE
  if (!origin || !website) return
  try {
    const { event_name, page_type, source } = JSON.parse(body)
    void fetch(new URL('/api/send', origin), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 FolioMetrics/1.0',
      },
      body: JSON.stringify({
        type: 'event',
        payload: {
          website,
          hostname: 'www.folio.example',
          url: '/' + page_type,
          name: event_name,
          data: { source },
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    })
      .then((response) => {
        if (!response.ok)
          console.warn('Umami counter rejected', response.status)
      })
      .catch(() => console.warn('Umami counter unavailable'))
  } catch {
    console.warn('Umami counter configuration invalid')
  }
}
