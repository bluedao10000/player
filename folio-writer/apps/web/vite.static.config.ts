import { messagesFor } from './src/features/i18n/catalog'
import { registry } from './src/features/i18n/registry'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

const globalSite = process.env.FOLIO_WORKER_FULL_SITE === 'true'

export default defineConfig({
  define: {
    'import.meta.env.FOLIO_SITE_POLICY': JSON.stringify(globalSite ? 'global' : 'domestic'),
    'import.meta.env.FOLIO_WALLET_CHAIN': JSON.stringify(globalSite ? process.env.WALLET_CHAIN_ID ?? '' : ''),
  },
  plugins: [
    tanstackRouter({
      routeFileIgnorePattern: '^(en\\.|art\\.|reader-auth|api\\.|robots|sitemap|healthz)',
      generatedRouteTree: './src/routeTree.public.gen.js',
      disableTypes: true,
      autoCodeSplitting: true,
    }),
    react(),
    {
      name: 'folio-reader-assets',
      transformIndexHtml(html) {
        const policy = globalSite ? ' data-folio-site-policy="global"' : ''
        return html.replace(/<html lang="[^"]+">/, `<html lang="${registry.zh.tag}"${policy}>`)
          .replace(/<!--folio-head-->.*?<!--\/folio-head-->/,
            `<!--folio-head--><title>${messagesFor('zh').t('brand.name')}</title><!--/folio-head-->`)
      },
      async writeBundle({ dir }) {
        if (!dir) throw new Error('Missing site output')
        const html = await readFile(join(dir, 'index.html'), 'utf8')
        const assets = html.match(/<script [^>]*src="\/assets\/[^"]+"[^>]*><\/script>|<link [^>]*href="\/assets\/[^"]+"[^>]*>/g)
        if (!assets?.some(tag => tag.startsWith('<script'))) throw new Error('Missing reader entry')
        await writeFile(join(dir, 'folio-assets.html'), (globalSite ? '<!--folio-site-policy:global-->\n' : '') + assets.join('\n'))
      },
    },
  ],
  build: { outDir: 'dist/site' },
})
