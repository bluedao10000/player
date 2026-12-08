const assetPath = /^\/assets\/(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/i
const assetTag = /\s*(?:<script([ \t\n\r\f][^<>]*)><\/script>|<link([ \t\n\r\f][^<>]*)>)/

function isModuleEntry(script: boolean, rawAttributes: string) {
  const attribute = /[ \t\n\r\f]+([a-z]+)(?:[ \t\n\r\f]*=[ \t\n\r\f]*(["'])(.*?)\2)?/y
  const allowed = script ? ['type', 'crossorigin', 'src'] : ['rel', 'crossorigin', 'href']
  const attributes = new Map<string, string>()
  let end = 0
  for (let field; (field = attribute.exec(rawAttributes)); end = attribute.lastIndex) {
    const [, name, , value] = field
    if (!allowed.includes(name) || attributes.has(name)) throw new Error('Invalid reader asset attributes')
    attributes.set(name, value ?? '')
  }
  const path = attributes.get(script ? 'src' : 'href')
  if (/[^ \t\n\r\f]/.test(rawAttributes.slice(end)) || !path || !assetPath.test(path))
    throw new Error('Invalid reader asset tag')
  return script && attributes.get('type') === 'module' && path.endsWith('.js')
}

export function hasReaderModuleTag(html: string) {
  const match = new RegExp(assetTag.source + '$').exec(html)
  if (match?.index !== 0) return false
  try {
    return isModuleEntry(match[1] !== undefined, match[1] ?? match[2])
  } catch {
    return false
  }
}

export function validateReaderAssetTags(tags: string) {
  const tag = new RegExp(assetTag, 'y')
  let position = 0
  let moduleEntry = false
  for (let match; (match = tag.exec(tags)); position = tag.lastIndex) {
    if (isModuleEntry(match[1] !== undefined, match[1] ?? match[2])) moduleEntry = true
  }
  if (tags.slice(position).trim()) throw new Error('Invalid reader asset fragment')
  if (!moduleEntry) throw new Error('Missing reader module entry')
  return tags
}
