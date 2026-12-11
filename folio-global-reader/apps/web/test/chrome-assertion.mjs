import assert from 'node:assert/strict'
import { parse } from 'parse5'

export function localizedChrome(html, locale = 'en') {
  const chrome = []
  function inspect(node, conversation = false) {
    if (['script', 'style', 'code'].includes(node.tagName)) return
    if (node.tagName === 'title' && node.parentNode?.tagName === 'head') return
    const attrs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]))
    conversation ||= attrs.class?.split(/\s+/).some(name => name === 'wc-answer' || name === 'exploration-turns')
    if ('data-source-text' in attrs && 'lang' in attrs) return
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
  if (locale === 'en') assert.doesNotMatch(copy, /\p{Script=Han}/u)
  return copy
}

export const englishChrome = html => localizedChrome(html)

export const readerLocales = {
  en: { tag: 'en', hreflang: 'en', og: 'en_US', autonym: 'English', form: 'Language' },
  zh: { tag: 'zh-CN', hreflang: 'zh-Hans', og: 'zh_CN', autonym: '简体中文', form: '语言' },
  ja: { tag: 'ja', hreflang: 'ja', og: 'ja_JP', autonym: '日本語', form: '表示言語' },
  ko: { tag: 'ko', hreflang: 'ko', og: 'ko_KR', autonym: '한국어', form: '표시 언어' },
}

export async function openLanguageOptions(disclosure) {
  if (await disclosure.getAttribute('open') === null) await disclosure.locator('summary').click()
  const form = disclosure.locator('form')
  await form.waitFor()
  return form
}

export async function assertMobileSwitcher(disclosure, current) {
  const { form: label, autonym, tag } = readerLocales[current]
  const trigger = disclosure.locator('summary')
  await trigger.scrollIntoViewIfNeeded()
  assert.equal(await trigger.getAttribute('aria-label'), `${label}: ${autonym}`)
  assert.equal(await trigger.textContent(), autonym)
  assert.equal(await trigger.locator('span').getAttribute('lang'), tag)
  assert.equal(await disclosure.locator('form').isVisible(), false)
  const box = await trigger.boundingBox()
  assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box))
  const form = await openLanguageOptions(disclosure)
  assert.equal(await form.getAttribute('aria-label'), label)
  const layout = await form.evaluate(node => {
    const bounds = element => {
      const { top, right, bottom, left, width, height } = element.getBoundingClientRect()
      return { top, right, bottom, left, width, height }
    }
    const buttons = [...node.querySelectorAll('button')]
    return {
      width: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      controls: buttons.map(button => {
        const box = bounds(button)
        const range = document.createRange()
        range.selectNodeContents(button)
        const text = bounds(range)
        return {
          box, text, type: button.type, id: button.value, name: button.name, lang: button.lang, label: button.textContent,
          current: button.getAttribute('aria-current'),
          hit: button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
        }
      }),
    }
  })
  assert.equal(layout.width, 390)
  assert.equal(layout.documentWidth, layout.width)
  assert.deepEqual(layout.controls.map(({ id, lang, label, current: active, type, name }) =>
    [id, lang, label, active, type, name]), Object.entries(readerLocales).map(([id, { tag, autonym }]) =>
    [id, tag, autonym, id === current ? 'true' : null, 'submit', 'to']))
  for (const [index, { box, text, hit }] of layout.controls.entries()) {
    assert.ok(hit && box.width >= 32 && box.height >= 44, JSON.stringify(layout.controls[index]))
    assert.ok(box.left >= 0 && box.right <= layout.width, JSON.stringify(box))
    assert.ok(text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom)
    for (const { box: other } of layout.controls.slice(0, index)) {
      assert.ok(box.left >= other.right || box.right <= other.left || box.top >= other.bottom || box.bottom <= other.top)
    }
  }
  return form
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
