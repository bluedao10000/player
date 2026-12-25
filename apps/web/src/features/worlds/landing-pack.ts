const packUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function landingPack(search: string) {
  const values = new URLSearchParams(search).getAll('utm_content')
  if (values.length !== 1) return
  const pack = values[0].toLowerCase()
  if (packUuid.test(pack)) return pack
}
