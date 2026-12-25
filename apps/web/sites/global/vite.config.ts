import { fileURLToPath } from 'node:url'
import { serverKnowledgeApiUrl } from '@anime/global-shared/knowledge'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'

const localized = process.env.FOLIO_LOCALE_ROUTING === 'true' &&
  process.env.FOLIO_GLOBAL_PUBLIC_ONLY !== 'true' && process.env.FOLIO_GLOBAL_READER !== 'true'

export default defineConfig({
  define: {
    'import.meta.env.FOLIO_LOCALE_ROUTING': JSON.stringify(localized),
    'import.meta.env.FOLIO_WALLET_CHAIN': JSON.stringify(process.env.WALLET_CHAIN_ID ?? ''),
    'import.meta.env.FOLIO_SITE_POLICY': JSON.stringify(process.env.FOLIO_WORKER_FULL_SITE === 'true' ? 'global' : 'domestic'),
  },
  resolve: {
    alias: [
      { find: '../lib/document', replacement: fileURLToPath(new URL('./src/lib/document.local.tsx', import.meta.url)) },
      ...(!localized ? [{ find: /^\.\/routeTree\.localized\.gen$/, replacement: fileURLToPath(new URL('./src/routeTree.gen.ts', import.meta.url)) }] : []),
    ],
  },
  plugins: [tanstackStart({ router: {
    routeFileIgnorePattern: localized ? '^en\\.' : '^\\$locale\\.',
    generatedRouteTree: localized ? 'routeTree.localized.gen.ts' : 'routeTree.gen.ts',
  } }), react()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WEB_PORT ?? 4330),
    strictPort: true,
    proxy: { '/api/v1/knowledge': serverKnowledgeApiUrl() },
  },
})
