import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

export default defineConfig({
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
        await writeFile(join(dir, 'folio-assets.html'), assets.join('\n'))
      },
    },
  ],
  build: { outDir: 'dist/site' },
})
