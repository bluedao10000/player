import { createFileRoute } from '@tanstack/react-router'
import { iosReaderResponse } from '../features/reader/ios-data.server'

export const Route = createFileRoute('/ios-data/$')({
  server: {
    handlers: {
      GET: ({ params, request }) => iosReaderResponse(params._splat ?? '', request),
      HEAD: async ({ params, request }) => {
        const response = await iosReaderResponse(params._splat ?? '', request)
        await response.body?.cancel()
        return new Response(null, { status: response.status, headers: response.headers })
      },
      ANY: () => new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } }),
    },
  },
})
