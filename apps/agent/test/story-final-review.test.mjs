import test from 'node:test'
import assert from 'node:assert/strict'
import { finalSources, finalVerdict, parseFinalDraft } from '../src/story-final-review.ts'

const ids = ['w/1/ch/evidence/arrival','w/1/ch/evidence/deal','w/1/assertion/3']
const cards = [
  {id:ids[0],kind:'evidence',assertionType:'fact',text:'乘客晴和明到了车站，商贩白和青在隔壁候车。',position:1,evidenceIds:[ids[0]]},
  {id:ids[1],kind:'evidence',assertionType:'fact',text:'两人走进对街的小店，打算卖掉手里的货物。',position:2,evidenceIds:[ids[1]]},
  {id:ids[2],kind:'assertion',assertionType:'interpretation',predicate:'pacing',text:'行李被放下时才插入离家时的回忆。',position:3,narrativeOrder:3,evidenceIds:[ids[0],ids[1]]},
]
const question = {mode:'scene_interpretation',primary:'get_story_events',supporting:[]}
const draft = {segments:[{type:'fact',text:'白和青去了对街的小店，想卖掉货物。',sources:[0,1]}]}
const OK = {approved:true,checks:{identity:true,order:true,coverage:true,support:true},proofs:[{index:0,sources:[1,0]}],issues:[]}

test('final source indexes preserve chapter position and event/reading distinctions', () => {
  const out=finalSources([cards[2],cards[1]])
  assert.equal(out[0].index,0)
  assert.deepEqual(out[0].evidenceIds,[ids[0],ids[1]])
  assert.equal(out[0].storyFrom,undefined)
  assert.equal(out[0].narrativeOrder,3)
  assert.equal(out[1].position,2)
  assert.equal(out[1].index,1)
})

test('edited draft binds every segment to provided sources and preserves its mode',()=>{
  const parsed=parseFinalDraft(draft,cards,question)
  assert.deepEqual(parsed,[{type:'fact',text:draft.segments[0].text,cardIds:ids.slice(0,2)}])
  for (const item of [{type:'fact',sources:[2]}, {type:'hypothesis',sources:[0]}, {type:'hook',sources:[0]},
    {type:'fact',sources:[-1]}, {type:'fact',sources:[3]}, {type:'fact',sources:['0']}, {type:'fact',sources:[0,0]}]) {
    assert.equal(parseFinalDraft({segments:[...draft.segments,{...item,text:'可确定这件事。'}]},cards,question),undefined)
  }
  assert.ok(parseFinalDraft({segments:[{type:'hypothesis',text:'如果换一条路，便可能迟一些到站。',sources:[0]}]},cards,{...question,counterfactual:true}))
})

test('retelling cannot pass a copied source or an open question followed by more narration',()=>{
  const c={...cards[0],text:'列车开进站台；一名乘客跳上车，另一名乘客拎着大包追赶，最后在车门关闭前赶了上来。'}
  const telling={...question,mode:'storytelling'}
  const copied={type:'fact',text:c.text,sources:[0]}
  assert.equal(parseFinalDraft({segments:[copied]},[c],telling),undefined)
  assert.ok(parseFinalDraft({segments:[copied]},[c],question))
  assert.equal(parseFinalDraft({segments:[{type:'hook',text:'他们赶得上吗？',sources:[0]},...draft.segments]},cards,telling),undefined)
})

test('independent verdict binds every checked excerpt to the whole edited answer',()=>{
  const rendered=parseFinalDraft(draft,cards,question)
  assert.deepEqual(finalVerdict(OK,rendered,cards),{accepted:true,issues:[]})
  for(const check of Object.keys(OK.checks)) {
    const rejected={...OK,checks:{...OK.checks,[check]:false},issues:['末句补入了前一刻的动作。']}
    assert.equal(finalVerdict(rejected,rendered,cards).accepted,false)
  }
  for(const proofs of [[],[{index:1,sources:[0,1]}],[{index:0,sources:[0]}],[{index:0,sources:[1,2]}],
    [{index:0,sources:[1,1]}],[{index:0,sources:[0,1]},{index:0,sources:[0,1]}]]) {
    assert.equal(finalVerdict({...OK,proofs},rendered,cards).accepted,false)
  }
  assert.equal(finalVerdict({...OK,issues:['“两人”在上一段指向另外两名乘客。']},rendered,cards).accepted,false)
  assert.equal(finalVerdict({...OK,approved:false},rendered,cards).accepted,false)
  assert.equal(finalVerdict({approved:true},rendered,cards).accepted,false)
})


test('structured problem and correction retain bounded repair feedback and always reject',()=>{
  const parts=parseFinalDraft(draft,cards,question)
  const structured={segment:0,check:'identity',problem:'只写到一个人的选择。',fix:'请写出该人物的名字。',untrusted:'意外的字段'}
  const rejected=finalVerdict({...OK,issues:[structured]},parts,cards)
  assert.equal(rejected.accepted,false)
  assert.match(rejected.issues[0],/第 1 段.*一个人的选择.*该人物的名字/)
  assert.doesNotMatch(rejected.issues[0],/意外的字段/)
  for (const issue of [{fix:'只有建议'},null,[{problem:'嵌套'}],0]) assert.equal(finalVerdict({...OK,issues:[issue]},parts,cards).accepted,false)
  const actualForm=finalVerdict({...OK,issues:[{segment:0,issue:'错误地颠倒两次相遇。'}]},parts,cards)
  assert.match(actualForm.issues[0],/第 1 段.*颠倒/)
  const oversized=finalVerdict({...OK,issues:[{problem:'多'.repeat(500)}]},parts,cards)
  assert.equal([...oversized.issues[0]].length,250)
})
