/** Exercise dual review isolation with deterministic labelled probes. */
import { reviewStoryTracks } from '../../apps/agent/src/story-runtime-review.ts'
import { buildRuntimeUnderstanding, collectRuntimeEvidence } from '../../apps/agent/src/story-runtime-evidence.ts'
import assert from 'node:assert/strict'

const sourceId = 'calibration/1/scene/evidence/1'
const original = ['米拉扣住了舱门。', '罗安递给她一把钥匙。', '潮水已经漫过第二级台阶。']
const evidence = {
  id: sourceId, kind: 'evidence', title: '合成校准场景', text: original.join(''),
  href: '/calibration', source: '本地合成校准场景', domain: 'passage', predicate: 'observation',
  assertionType: 'fact', evidenceIds: [sourceId], position: 1,
}
const state = await buildRuntimeUnderstanding(collectRuntimeEvidence([evidence], {
  work: 'calibration', primaryCardIds: [sourceId],
}), '谁把钥匙交给了谁？')

const probes = {
  control: { text: original.join(''), verdict: [true, true, true] },
  'fact-only': { text: original.join('').replace('第二级', '第五级'), verdict: [false, true, true] },
  'story-only': {
    text: [original[0], original[1], original[1], original[2]].join(''),
    verdict: [true, false, false],
  },
}

const results = Object.fromEntries(['fact', 'story', 'story-cross'].map(track => [track, {}]))
for (const [name, probe] of Object.entries(probes)) {
  const started = []
  const receipt = await reviewStoryTracks('calibration', '讲清两人如何在舱门口作出选择。', 'storytelling',
    state, [evidence], [{ type: 'fact', text: probe.text, cardIds: [sourceId] }],
    async (stage, _instructions, role, input) => {
      assert.deepEqual(input.snapshot, state)
      assert.equal(role, 'verifier')
      assert.ok(!Object.hasOwn(input, 'verdict'))
      started.push(stage)
      await Promise.resolve()
      assert.equal(started.length, 3)
      const text = input.items[0].text
      const sentences = text.match(/[^。]+。/gu) ?? []
      const checks = Object.fromEntries(input.criteria.map(key => [key, true]))
      const issues = []
      if (stage.endsWith('-facts')) {
        const visible = input.snapshot.evidence[0].source_text
        const wrong = sentences.find(sentence => !visible.includes(sentence))
        if (wrong) {
          checks.accuracy = false
          issues.push({ paragraph: 0, criterion: 'accuracy', reason: '事实句与依据不同。' })
        }
      } else {
        const repetitive = stage.endsWith('-story-editor')
          ? sentences.length !== new Set(sentences).size
          : /([^。]+。)\1/u.test(text)
        if (repetitive) {
          checks.expression = false
          issues.push({ paragraph: 0, criterion: 'expression', reason: '同一个行动句连续出现。' })
        }
      }
      return { checks, issues }
    })
  const observed = [receipt.fact.pass, ...receipt.story.votes]
  assert.deepEqual(observed, probe.verdict, name)
  Object.values(results).forEach((track, index) => {
    track[name] = { grade: observed[index] ? 'pass' : 'fail' }
  })
}
process.stdout.write(JSON.stringify({
  kind: 'local-deterministic-integration', passes: true, results,
}, null, 2) + '\n')
