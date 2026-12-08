import assert from 'node:assert/strict'
import test from 'node:test'
import { identityConstraint, narrativeConstraint } from '../src/art-direction.ts'
import { generationPrompt, reviewPrompt } from '../src/media.ts'

// No provider, image cache or published asset is needed to exercise these branches.
test('portraits and both scene layouts keep their own framing through generation and review', () => {
  const base = { slot: 1, round: 1, focus: 37, reason: '' }
  const art = { series: '示例动画', brief: '蓝色的小鸟歪了歪头。' }
  const cases = [
    [{ ...base, batch: 'cfg-1', art: { ...art, kind: 'portrait' } }, /圆形头像安全区/, /52px 圆形头像/],
    [{ ...base, batch: 'cfg-1', art: { ...art, kind: 'scene' } }, /左下.*标题安全区/, /左下标题/],
    [{ ...base, batch: 'mio' }, /下方留出排字安全区/, /下方排字/],
    [{ ...base, batch: 'bebop-portrait' }, /杰特/, /杰特/],
    [{ ...base, batch: 'bebop-e3' }, /两枚.*筹码/, /两枚.*筹码/],
  ]
  for (const [job, framing, preview] of cases) {
    const generation = generationPrompt(job), review = reviewPrompt(job)
    assert.match(generation, framing)
    assert.match(review, preview)
    assert.match(generation, /不照抄参考图站姿/)
    assert.match(generation, /无文字、无水印/)
    assert.deepEqual([...review.matchAll(/^(\w+)：/gm)].map(m => m[1]), ['identity', 'scene', 'anatomy', 'clean', 'crop'])
    assert.match(review, /只查第二图/)
    if (job.art) {
      assert.ok(generation.includes(art.series) && generation.includes(art.brief) && review.includes(art.brief))
      assert.doesNotMatch(generation, /九十年代|赛璐璐|斯派克|阿澪/)
    }
  }
  assert.ok(generationPrompt({ ...cases[0][0], round: 2, reason: '帽徽颜色不符' }).includes('帽徽颜色不符'))
})

test('a frontend circle mask is never printed into a reusable portrait master', () => {
  const job={batch:'bebop-portrait',position:2,slot:2,focus:50,round:1,reason:''}
  assert.match(generationPrompt(job),/原件是满版方画/)
  assert.match(reviewPrompt(job),/原件如自行画圆盘或留白角/)
})

test('generation and review keep role identity separate from staging and evidence', () => {
  const job = {
    batch: 'cfg-1', slot: 1, round: 1, focus: 50, reason: '',
    art: { kind: 'scene', series: '示例', placement: 'action', referenceName: '旅人', brief: '旅人跳下舷梯，手护着旧钥匙。' },
  }
  const alternate = { ...job, art: { ...job.art, brief: '旅人蹲下查看旧钥匙。' } }
  for (const prompt of [generationPrompt, reviewPrompt]) {
    for (const [input, action] of [[job, '跳下舷梯'], [alternate, '蹲下查看']]) {
      const text = prompt(input)
      assert.ok(text.includes(identityConstraint) && text.includes(narrativeConstraint))
      assert.match(text, new RegExp(action))
      assert.doesNotMatch(text, /保留.*(?:站位|可辨动作)|复制参考图/)
    }
    const interaction = prompt({ ...job, art: { ...job.art, placement: 'interaction', companion: { name: '邮差' },
      brief: '旅人递来钥匙，邮差接过。' } })
    assert.match(interaction, /左侧为旅人，右侧为邮差/)
    assert.match(interaction, /分别比对两人的身份特征/)
    assert.match(interaction, /旅人递来钥匙，邮差接过/)
    const other = prompt({ ...job, art: { ...job.art, referenceName: '邮差', brief: '邮差整理信封。' } })
    assert.match(other, /角色参考对应邮差/)
    assert.doesNotMatch(other, /旅人/)
  }
})
