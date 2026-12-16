// URL.href percent-encodes Unicode before Byte-mode encoding.
export async function qrMatrix(href: string) {
  if (!/^[\x21-\x7e]+$/.test(href)) throw Error('Expected an encoded URL')
  const { default: qr } = await import('qrcode-generator')
  const code = qr(0, 'M')
  code.addData(href, 'Byte')
  code.make()
  const size = code.getModuleCount()
  return Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => code.isDark(y, x)))
}

export function drawQr(ctx: CanvasRenderingContext2D, matrix: boolean[][], right: number, center: number) {
  // Integer physical pixels at 3x, including four quiet modules on every side.
  const step = Math.floor(336 / (matrix.length + 8))
  const width = (matrix.length + 8) * step
  const left = right * 3 - width
  const top = Math.round(center * 3 - width / 2)
  ctx.save()
  ctx.resetTransform()
  ctx.fillStyle = '#fff'
  ctx.fillRect(left, top, width, width)
  ctx.fillStyle = '#000'
  matrix.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) ctx.fillRect(left + (4 + x) * step, top + (4 + y) * step, step, step)
  }))
  ctx.restore()
}
