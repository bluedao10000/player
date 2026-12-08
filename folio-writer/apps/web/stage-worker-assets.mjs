import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { bundledImages } from './src/lib/images.generated.ts'

for (const pathname of Object.keys(bundledImages)) {
  const dest = join('dist/cloudflare/assets', pathname.slice(1))
  await mkdir(dirname(dest), { recursive: true })
  await copyFile(join('public', pathname.slice(1)), dest)
}
