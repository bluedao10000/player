import { createFileRoute } from '@tanstack/react-router'
import { robots } from '../features/seo/sitemap.server'

export const Route = createFileRoute('/robots.txt')({
  server: { handlers: { GET: () => robots() } },
})
