import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

import { imageBuildConfig, verifySite } from './vite.images.ts'

import { analyticsDomain } from './sites/cn/config.ts'

const origins = imageBuildConfig(process.env)

export default defineConfig({
  define: {
    'import.meta.env.VITE_IMAGE_PUBLIC_ORIGIN': JSON.stringify(origins.img),
    'import.meta.env.VITE_MEDIA_PUBLIC_ORIGIN': JSON.stringify(origins.media),
    'import.meta.env.VITE_CHAT_COMPANION_ENABLED': JSON.stringify(process.env.VITE_CHAT_COMPANION_ENABLED ?? 'false'),
    'import.meta.env.VITE_CHAT_COMPANION_ALLOWLIST': JSON.stringify(process.env.VITE_CHAT_COMPANION_ALLOWLIST ?? ''),
    'import.meta.env.VITE_CHAT_COMPANION_MANIFEST_URL': JSON.stringify(process.env.VITE_CHAT_COMPANION_MANIFEST_URL ?? ''),
  },
  publicDir: false,
  plugins: [
    tanstackRouter({
      routeFileIgnorePattern: '^(art\\.|ios-|reader-auth|api\\.|robots|sitemap|healthz)',
      generatedRouteTree: './src/routeTree.public.gen.js',
      disableTypes: true,
      autoCodeSplitting: true,
    }),
    react(),
    {
      name: 'folio-reader-assets',
      async writeBundle({ dir }) {
        if (!dir) throw new Error('Missing site output')
        const html = await readFile(join(dir, 'index.html'), 'utf8')
        const assets = html.match(/<script [^>]*src="\/assets\/[^"]+"[^>]*><\/script>|<link [^>]*href="\/assets\/[^"]+"[^>]*>/g)
        if (!assets?.some(tag => tag.startsWith('<script'))) throw new Error('Missing reader entry')
        // Enable cross-document navigation before external stylesheets arrive on SSI pages.
        const transition = html.match(/<style>[^<]*@view-transition[^<]*<\/style>/)?.[0]
        if (!transition) throw new Error('Missing reader transition styles')
        if (process.env.FOLIO_SITE_DOMAIN === analyticsDomain) {
          // Both the static shell and server-rendered documents need the same inline tag.
          const source = await readFile(new URL('./src/features/analytics/baidu-head.js', import.meta.url), 'utf8')
          const tag = '<script>' + source + '</script>'
          assets.unshift(tag)
          await writeFile(join(dir, 'index.html'), html.replace('</head>', () => tag + '</head>'))
        }
        assets.unshift(transition)
        await writeFile(join(dir, 'folio-assets.html'), assets.join('\n'))
        verifySite(dir, origins)
      },
    },
  ],
  build: { outDir: 'dist/site' },
})
