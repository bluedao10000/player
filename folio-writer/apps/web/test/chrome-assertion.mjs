import assert from 'node:assert/strict'
import { parse } from 'parse5'

export function englishChrome(html) {
  const chrome = []
  function inspect(node, conversation = false) {
    if (['script', 'style', 'code'].includes(node.tagName)) return
    if (node.tagName === 'title' && node.parentNode?.tagName === 'head') return
    const attrs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]))
    conversation ||= attrs.class?.split(/\s+/).some(name => name === 'wc-answer' || name === 'exploration-turns')
    if ('data-source-text' in attrs && attrs.lang) return
    if (conversation && attrs.lang) return
    if (node.tagName === 'button' && node.parentNode?.tagName === 'form' && attrs.name === 'to' && attrs.lang) return
    if (node.nodeName === '#text') chrome.push(node.value)
    for (const [name, value] of Object.entries(attrs)) {
      if (/^(alt|title|placeholder|aria-label|aria-description|aria-valuetext)$/.test(name)) chrome.push(value)
    }
    for (const child of node.childNodes ?? []) inspect(child, conversation)
  }
  inspect(parse(html, { scriptingEnabled: false }))
  const copy = chrome.join('\n')
  assert.doesNotMatch(copy, /\p{Script=Han}/u)
  return copy
}

export function textLanguages(html, text) {
  const languages = []
  function inspect(node, inherited) {
    if (['script', 'style'].includes(node.tagName)) return
    const lang = node.attrs?.find(attribute => attribute.name === 'lang')?.value ?? inherited
    if (node.nodeName === '#text' && node.value.includes(text)) languages.push(lang)
    for (const child of node.childNodes ?? []) inspect(child, lang)
  }
  inspect(parse(html, { scriptingEnabled: false }))
  return languages
}
