import { createRoot } from 'react-dom/client'
import { createRouter, RouterProvider } from '@tanstack/react-router'
import { readerViewFor } from './features/global/route-view'
import { domesticView, registry } from './features/i18n/registry'
import { routeTree } from './routeTree.public.gen.js'

const localeRouting = document.documentElement.dataset.folioLocalized === 'true'
const router = createRouter({
  routeTree, scrollRestoration: true, trailingSlash: 'preserve',
  context: { localeRouting, view: domesticView, overlay: document.documentElement.dataset.folioOverlay === 'true' },
})

function syncLanguage(pathname: string) {
  document.documentElement.lang = registry[readerViewFor(pathname, localeRouting).locale].tag
}

async function mount() {
  await router.load()
  syncLanguage(router.state.location.pathname)
  router.subscribe('onResolved', ({ toLocation }) => syncLanguage(toLocation.pathname))
  document.head.querySelectorAll('[data-landing]').forEach(node => node.remove())
  createRoot(document.getElementById('app')!).render(<RouterProvider router={router} />)
}
void mount()
