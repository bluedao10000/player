import { createRoot } from 'react-dom/client'
import { createRouter, RouterProvider } from '@tanstack/react-router'
import { routeTree } from './routeTree.public.gen.js'
import { captureInitialHomeSearch } from './features/worlds/home-search-handoff'

const router = createRouter({ routeTree, scrollRestoration: true })
const trackPage = window.folioBaiduSync
if (trackPage) router.subscribe('onResolved', trackPage)
async function mount() {
  if (document.head.querySelector('[data-landing]')) {
    await router.load()
    document.head.querySelectorAll('[data-landing]').forEach(node => node.remove())
  }
  captureInitialHomeSearch()
  createRoot(document.getElementById('app')!).render(<RouterProvider router={router} />)
}
void mount()
