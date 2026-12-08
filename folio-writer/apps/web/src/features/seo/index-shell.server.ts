import { html as htmlNamespace, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { PageId } from '../global/paths'
import type { ReaderView } from '../i18n/registry'
import { messagesFor } from '../i18n/catalog'
import { rawQuery, discardBody, mediaType } from '../../lib/worker-http'
import { escapeHtml, htmlLanguageForm, htmlMetadata } from './html.server'
import { pageMetadata, sourceCoverage } from './metadata'
import { hasReaderModuleTag } from './asset-tags.server'

function inspectShell(source: string, headSlot: RegExpExecArray) {
  const headStart = headSlot.index
  const headEnd = headStart + headSlot[0].length
  let mountCount = 0
  let mount: DefaultTreeAdapterTypes.Element['sourceCodeLocation']
  let moduleEntry = false

  function visit(node: DefaultTreeAdapterTypes.Node, inBody = false, inert = false) {
    if ('tagName' in node) {
      const isHtml = node.namespaceURI === htmlNamespace.NS.HTML
      inBody ||= isHtml && node.tagName === 'body'
      inert ||= isHtml && node.attrs.some(({ name }) => name === 'inert')
      const location = node.sourceCodeLocation
      const outsideHead = location?.endTag && (location.endOffset <= headStart || location.startOffset >= headEnd)
      if (node.attrs.some(({ name, value }) => name === 'id' && value === 'app')) {
        mountCount++
        if (inBody && !inert && isHtml && node.tagName === 'div' && outsideHead) {
          const children = node.childNodes.filter(child => !('value' in child) || child.value.trim())
          const [marker] = children
          if (children.length === 1 && 'data' in marker && marker.data === 'folio-noscript') mount = location
        }
      }
      if (isHtml && node.tagName === 'script' && outsideHead && location) {
        moduleEntry ||= hasReaderModuleTag(source.slice(location.startOffset, location.endOffset))
      }
      if (node.tagName === 'template' || node.tagName === 'noscript') return
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, inBody, inert)
  }

  visit(parse(source, { sourceCodeLocationInfo: true, scriptingEnabled: true }))
  if (mountCount !== 1 || !mount) throw new Error('Invalid reader shell mount')
  if (!moduleEntry) throw new Error('Missing reader module entry')
  return mount
}

export async function indexShell(url: URL, page: PageId, view: ReaderView, fetchAsset: (request: Request) => Promise<Response>) {
  const meta = pageMetadata(view, page, sourceCoverage, url.origin)
  const { t } = messagesFor(view.locale)
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': meta.tag, 'Cache-Control': 'private, no-store' }
  try {
    const asset = await fetchAsset(new Request(new URL('/index.html', url)))
    if (asset.status !== 200 || mediaType(asset.headers) !== 'text/html') {
      discardBody(asset)
      throw new Error('Missing reader shell')
    }
    const template = await asset.text()
    const head = /<!--folio-head-->[\s\S]*?<!--\/folio-head-->/g
    const html = /<html lang="zh-CN">/g
    const headSlots = [...template.matchAll(head)]
    if (headSlots.length !== 1 || [...template.matchAll(html)].length !== 1 ||
        template.split('<!--folio-head-->').length !== 2 ||
        template.split('<!--/folio-head-->').length !== 2 ||
        template.split('<!--folio-noscript-->').length !== 2) throw new Error('Invalid reader shell')
    const mount = inspectShell(template, headSlots[0])
    const next = url.pathname + rawQuery(url)
    const fallback = meta.fallback ? `<p>${escapeHtml(t('source.notice'))}</p>` : ''
    const controls = `<div id="app"><noscript><main class="wrap"${page.kind === 'me' ? ' id="account"' : ''}><h1>${escapeHtml(meta.title)}</h1>${fallback}${htmlLanguageForm(view, next)}</main></noscript></div>`
    const withControls = template.slice(0, mount.startOffset) + controls + template.slice(mount.endOffset)
    return new Response(withControls.replace(head, () => htmlMetadata(meta))
      .replace(html, `<html lang="${meta.tag}" data-folio-localized="true">`), { headers })
  } catch {
    return new Response(t('status.unavailable'), {
      status: 503, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '60' },
    })
  }
}
