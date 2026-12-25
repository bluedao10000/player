import { defineConfig } from 'vite'

export default defineConfig({
  publicDir: false,
  ssr: { target: 'webworker', noExternal: true },
  build: {
    ssr: 'src/cloudflare-worker.ts',
    target: 'es2022',
    outDir: 'dist/cloudflare',
    emptyOutDir: true,
    rolldownOptions: { output: { format: 'es', entryFileNames: 'worker.mjs' } },
  },
})
