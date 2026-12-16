import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { capture, reviews } from '../../../tools/translations.mjs'
import { prepare, save, translateBatch } from '../../../tools/episode-translations.mjs'
import { fresh } from '../../../tools/auto-translate.mjs'
import { syntheticSources, translationFixture } from './translation-fixtures.mjs'

test('a newly released chapter and a body-only update are localized once per text across the catalog', async t => {
  const fixture = syntheticSources()
  const { sourcePath, reviewPath, close } = await translationFixture(fixture)
  t.after(close)
  const { work, world, chapterDetail, listings } = fixture
  const chapter = { slug: 'second', href: work.href + '/chapter/second', title: '月光下', episode: 2, label: '第 2 集' }
  world.chapters.push(chapter)
  listings.discovery.items[0].chapters.push(chapter)
  chapterDetail.next_chapter = chapter
  chapterDetail.blocks[0].text = '新的开头'
  const folder = join(sourcePath, 'pilots', work.slug, 'chapters')
  await save(join(folder, 'opening.json'), chapterDetail)
  await save(join(folder, 'second.json'), { work, chapter, scenes: [], blocks: [{ key: 'second', text: '月光下', anchors: [] }] })
  await save(join(sourcePath, 'world_' + work.slug + '.json'), world)
  await save(join(sourcePath, 'discovery.json'), listings.discovery)
  const input = await capture(sourcePath, 'synthetic', true)
  const output = join(sourcePath,'..','candidate')
  await cp(reviewPath,output,{recursive:true})
  const calls = []
  const ask = async req => {
    calls.push(req.task)
    if (req.task === 'review') return { approved: true }
    assert.deepEqual(req.sources.map(x => x.text).sort(), ['新的开头','月光下'])
    return { rows: req.sources.map(({text}) => text === '月光下' ? ['Moonlight','月の下で','달빛 아래'] : ['New beginning','新たな始まり','새 시작']) }
  }
  const result = await prepare(input,reviewPath,output,join(output,'..','cache'),ask)
  assert.deepEqual(calls,['translate','review'])
  assert.equal(result.changed.length,4)
  const built = await reviews(output,input,undefined,'synthetic')
  assert.deepEqual(built.missing,[])
  for (const locale of ['en','ja','ko']) {
    for (const page of ['chapter/second','chapter/opening','world','discovery'])
      assert.equal(built.records.get(locale+'/'+work.slug+'/'+page).status,'complete')
  }
  const unchanged = await prepare(input,output,output,join(output,'..','cache'),assert.fail)
  assert.deepEqual(unchanged.changed,[])
  const changed = structuredClone(chapterDetail)
  changed.blocks[0].text = '内容再次更新'
  await assert.rejects(fresh(async()=>changed,{},input,[work.slug+'/chapter/opening']),/Source changed/)
  input.inventory.delete(work.slug+'/chapter/second')
  await assert.rejects(prepare(input,output,output,output,assert.fail),/inventory shrank/)
})

test('reject missing locales, copied text and a negative review before signing', async () => {
  const input = [{field:'title',text:'月光下'}]
  for (const rows of [[['Moonlight','月の下で']], [['月光下','月の下で','달빛 아래']], [['Moonlight','月の下で','달빛 아래']]]) {
    await assert.rejects(translateBatch(async req => req.task === 'review' ? {approved:false} : {rows},'test',input,{}), /review failed/)
  }
})
