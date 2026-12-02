import test from 'node:test'
import assert from 'node:assert/strict'
import {jointOperationIssue} from '../src/story-joint-operation.ts'

const names=['阿夏','明子','莉亚','伊文','Aya','Kai']
test('sharing an assignment, target or vessel does not substantiate joint operation',()=>{
  for(const claim of ['阿夏和明子是搭档，曾一起驾栀子号出港。','阿夏和明子是同船的同伴，一起驾驶飞船返航。','阿夏和明子一起驾驶飞船返航。','阿夏与明子驾栀子号出港。','阿夏和明子到了码头。两人一同驾船返航。','Aya and Kai jointly piloted the shuttle.']) {
    assert.ok(jointOperationIssue(claim,['阿夏和明子在船上，两人要找同一名失主。','Aya and Kai travelled on the shuttle.'],names))
  }
  for (const neutral of ['阿夏和明子同船，明子驾驶飞船。','阿夏和明子共同驾驶各自的车。','阿夏和明子联手为企业掌舵。','阿夏和明子一起驾驶未来。','如果阿夏和明子驾驶飞船，返航可能推迟。']) {
    assert.equal(jointOperationIssue(neutral,[],names),undefined)
  }
  assert.equal(jointOperationIssue('Aya and Kai drive the story forward.',[],names),undefined)
  assert.equal(jointOperationIssue('阿夏和明子同船返航，追查失物。',[],names),undefined)
  assert.equal(jointOperationIssue('并没有证据证明阿夏和明子共同驾驶飞船。',[],names),undefined)
})

test('co-operation must be traceable to the same participants within one cited original',()=>{
  const claim='阿夏与明子驾驶飞船返航。'
  assert.equal(jointOperationIssue(claim,['明子和阿夏趁乱驾船逃走。'],names),undefined)
  assert.equal(jointOperationIssue(claim,['阿夏和明子都站在舷梯口。两人驾驶飞船离开了港口。'],names),undefined)
  assert.ok(jointOperationIssue(claim,['阿夏和明子上船。','两人驾驶飞船离开了港口。'],names))
  assert.ok(jointOperationIssue(claim,['阿夏和明子上船，莉亚和伊文到了。两人驾驶飞船离开。'],names))
  assert.ok(jointOperationIssue(claim,['阿夏和明子同行，明子驾驶飞船离开。'],names))
})
