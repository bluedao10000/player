import { createFileRoute } from '@tanstack/react-router'
import { globalPublic } from '../features/global/public.server'

export const Route = createFileRoute('/en/$')({
  server: { handlers: { GET: ({ request }) => globalPublic(request) } },
})
