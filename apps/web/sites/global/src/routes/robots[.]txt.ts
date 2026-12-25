import { createFileRoute } from '@tanstack/react-router'
import { robots } from '../features/seo/domestic-sitemap.server'

export const Route = createFileRoute('/robots.txt')({
  server: { handlers: { GET: () => robots(), HEAD: () => robots(true) } },
})
