import test from 'node:test'
import assert from 'node:assert/strict'
import { makeStoryBrief } from '../src/story-final-brief.ts'

const question = '小满如何取得信封、后来如何使用？店长当时知道什么？如果不交信呢？'
const intent = {primary:'get_character_decision',mode:'character_analysis',supporting:[],counterfactual:true}
const cards = [
  {id:'w/1/ch/evidence/a',kind:'evidence',text:'小满捡起了信封。店长那时还不知道这件事。'},
  {id:'w/1/ch/evidence/b',kind:'evidence',text:'小满把信交给店长后，店长才知道来信的内容。'},
]

test('brief preserves quoted subquestions, named actors, timing and conditional evidence', async () => {
  const calls = []
  const result = await makeStoryBrief(question,intent,cards,async(stage,instructions,role,payload)=>{
    calls.push([stage,role])
    assert.deepEqual(payload.sources.map(c=>[c.id,c.index]),cards.map((c,i)=>[c.id,i]))
    assert.deepEqual(payload.parts.map(f=>f.part),['小满如何取得信封','后来如何使用','店长当时知道什么','如果不交信呢'])
    return {rows:[
      {part:'店长当时知道什么?',kind:'known',source:0,quote:'店长那时还不知道这件事。',actor:'店长'},
      {part:'小满如何取得信封',kind:'action',source:'0',quote:'小满捡起了信封。',actor:'小满'},
      {part:'后来如何使用',kind:'method',source:1,quote:'小满把信交给店长',actor:'小满'},
      {part:'如果不交信呢',kind:'alternative',source:1,quote:'店长才知道来信的内容。'},
    ]}
  })
  assert.deepEqual(calls,[['brief','verifier']])
  assert.deepEqual(result.facets.map(f=>[f.part,f.beats[0].kind,f.beats[0].source,f.beats[0].actor]),[
    ['小满如何取得信封','action',0,'小满'],['后来如何使用','method',1,'小满'],
    ['店长当时知道什么','known',0,'店长'],['如果不交信呢','alternative',1,undefined],
  ])
})

test('brief drops invented or cross-source text and keeps unsupported facets separate from positive evidence', async () => {
  const rows = [{part:'如何取得信封',source:0,quote:'小满捡起了信封',kind:'fabricated tag',actor:'店长'},
    {part:'如何取得信封',source:1,quote:'小满捡起了信封'},
    {part:'后来如何使用',source:1,quote:'交信后大家就得救了'},
    {part:'无关问题',source:1,quote:'店长才知道'},null]
  const result = await makeStoryBrief(question,intent,cards,async()=>({rows,open:['如何取得信封','如果不交信呢','捏造的问题']}))
  assert.deepEqual(result,{facets:[
    {part:'如何取得信封',beats:[{kind:'detail',source:0,quote:'小满捡起了信封'}]},
    {part:'如果不交信呢',beats:[],unresolved:true},
  ]})
  assert.deepEqual(await makeStoryBrief(question,intent,cards,async()=>null),{facets:[]})
  assert.deepEqual(await makeStoryBrief(question,intent,[],async()=>{throw new Error('unneeded phase')}),{facets:[]})
})
