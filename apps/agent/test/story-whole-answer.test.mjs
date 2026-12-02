import test from 'node:test'
import assert from 'node:assert/strict'
import {wholeAnswer} from '../src/story-whole-answer.ts'

const cards = [
  {id:'w/1/ch/evidence/arrival',kind:'evidence',assertionType:'fact',text:'晴和明在车站候车。小夏和阿杰到了对街。',position:1,evidenceIds:['w/1/ch/evidence/arrival']},
  {id:'w/1/ch/evidence/deal',kind:'evidence',assertionType:'fact',text:'两人走进旧书店。小夏想把书卖给店员。',position:2,evidenceIds:['w/1/ch/evidence/deal']},
]
const question='谁在候车？谁打算卖书？'
const intent={mode:'world_guide',primary:'get_world_knowledge',supporting:[]}
const first={segments:[
  {type:'fact',text:'在车站等车的是晴和明。',sources:[0]},
  {type:'fact',text:'两人走进了旧书店，想把书卖掉。',sources:[1]},
]}
const revised={segments:[first.segments[0],{type:'fact',text:'想把书卖给店员的是小夏。',sources:[1]}]}
const recovered={segments:[{type:'fact',text:'晴、明在等车。另一路上，小夏想把书卖给店员。',sources:[0,1]}]}
const evidence={rows:[[0,0],[1,1]]}
const excerpt='晴和明在车站候车。\n\n小夏想把书卖给店员。'
const stages=['compose','verify','revise','recheck','sources','recompose','recomposed-check','excerpt-check']
const issue='第二段的“两人”接在晴和明后面，读者会以为是他们想卖书。'

async function exercise(stop, overrides={}, options={}) {
  const calls=[]
  const result=await wholeAnswer({question,language:'zh',context:{chapter:'ch'},cards,primaryIds:[cards[0].id],intent,...options,
    phase:async(stage,instructions,role,payload)=>{
      calls.push({stage,role,payload})
      assert.ok(instructions.length)
      assert.equal(payload.question,question)
      assert.deepEqual(payload.primarySources,[0])
      assert.deepEqual(payload.sources.map(c=>c.id),cards.map(c=>c.id))
      if(Object.hasOwn(overrides,stage))return overrides[stage]
      if(role==='renderer')return {compose:first,revise:revised,recompose:recovered}[stage]
      if(stage==='sources')return evidence
      const approved=stage===stop
      assert.equal(role,'verifier')
      assert.equal(payload.answer,payload.segments.map(s=>s.text).join('\n\n'))
      return {approved,checks:{identity:approved,order:true,support:true,coverage:true},issues:approved?[]:[issue],
        proofs:payload.segments.map(({index,sources})=>({index,sources}))}
    }})
  return {result,calls}
}
function expectAnswer(run,stage,answer) {
  assert.deepEqual(run.calls.map(c=>c.stage),stages.slice(0,stages.indexOf(stage)+1))
  const final=run.calls.at(-1)
  assert.equal(final.role,'verifier')
  assert.equal(final.payload.answer,answer)
  assert.equal(run.result.answer,answer)
  assert.deepEqual(run.result.items,final.payload.segments.map(({type,text,sources})=>({type,text,cardIds:sources.map(i=>cards[i].id)})))
  assert.deepEqual(run.result.cardIds,[...new Set(run.result.items.flatMap(s=>s.cardIds))])
}

test('returns the exact composed answer after an independent full approval',async()=>{
  const run=await exercise('verify',{compose:revised})
  expectAnswer(run,'verify',revised.segments.map(s=>s.text).join('\n\n'))
})

test('a rejected first draft is revised from its original text and specific feedback, then rechecked in full',async()=>{
  const run=await exercise('recheck')
  const revise=run.calls.find(c=>c.stage==='revise')
  assert.ok(revise.payload.issues.includes(issue))
  assert.deepEqual(revise.payload.previous.map(s=>s.text),first.segments.map(s=>s.text))
  expectAnswer(run,'recheck',revised.segments.map(s=>s.text).join('\n\n'))
})

test('after two failures, recomposes from whole source sentences and independently checks the rewritten text',async()=>{
  const run=await exercise('recomposed-check')
  const select=run.calls.find(c=>c.stage==='sources')
  assert.equal(select.role,'verifier')
  assert.deepEqual(select.payload.sources[1].passages,['两人走进旧书店。','小夏想把书卖给店员。'])
  const edit=run.calls.find(c=>c.stage==='recompose')
  assert.equal(edit.role,'renderer')
  assert.equal(edit.payload.extracts.map(s=>s.text).join('\n\n'),excerpt)
  expectAnswer(run,'recomposed-check',recovered.segments[0].text)
})

test('checks the final concatenated excerpt and exact paragraph references even when recomposition failed',async()=>{
  const run=await exercise('excerpt-check')
  expectAnswer(run,'excerpt-check',excerpt)
  assert.deepEqual(run.calls.at(-1).payload.segments.map(s=>s.sources),[[0],[1]])
})

test('rejects an excerpt with the wrong antecedent even after each sentence was selected from a cited source',async()=>{
  const unsafe={rows:[[0,0],[1,0]]}
  const run=await exercise('reject',{sources:unsafe,'excerpt-revise':revised})
  assert.deepEqual(run.calls.map(c=>c.stage),[...stages.slice(0,-1),'excerpt-revise','excerpt-recheck'])
  assert.equal(run.calls.at(-2).payload.extracts.map(s=>s.text).join('\n\n'),'晴和明在车站候车。\n\n两人走进旧书店。')
  assert.equal(run.result,undefined)
})

test('malformed editor JSON can be recovered, and a bare approval cannot publish unaudited excerpts',async()=>{
  const run=await exercise('reject',{compose:{segments:[{text:'无对应出处',type:'fact',sources:['0']}]},'excerpt-check':{approved:true}})
  assert.deepEqual(run.calls.map(c=>c.stage),stages.filter(s=>s!=='verify'))
  assert.ok(run.calls.find(c=>c.stage==='revise').payload.issues.length)
  assert.equal(run.result,undefined)
})


test('an irrelevant hypothesis outside the requested mode is removed before the full verifier reads actual text',async()=>{
  const offTopic={type:'hypothesis',text:'假如当时换个办法，也许不会如此。',sources:[0]}
  const run=await exercise('verify',{compose:{segments:[...revised.segments,offTopic]}})
  expectAnswer(run,'verify',revised.segments.map(s=>s.text).join('\n\n'))
  assert.deepEqual(run.calls[0].payload.allowedTypes,['fact','interpretation'])
})

test('malformed source selection uses real bounded passages to recompose and recheck',async()=>{
  for(const malformed of [{facies:[]},{rows:[[20,3]]},{rows:[['0',0]]},{}]) {
    const run=await exercise('recomposed-check',{sources:malformed})
    const seeds=run.calls.find(c=>c.stage==='recompose').payload.extracts
    assert.ok(seeds.length && seeds.length<=6)
    for(const seed of seeds)assert.ok(cards[seed.sources[0]].text.includes(seed.text))
    expectAnswer(run,'recomposed-check',recovered.segments[0].text)
  }
})

test('resolves a named person using adjacent same-chapter evidence before independent verification; no edition cast is sent',async()=>{
  const answer='阿杰也在对街，小夏想把书卖给店员。'
  const local={segments:[{type:'fact',text:answer,sources:[1]}]}
  const run=await exercise('verify',{compose:local},{castNames:['阿杰','未公开的名字']})
  expectAnswer(run,'verify',answer)
  assert.deepEqual(run.calls.at(-1).payload.segments[0].sources,[1,0])
  assert.ok(!JSON.stringify(run.calls).includes('未公开的名字'))
  const unresolved=await exercise('recheck',{compose:{segments:[{type:'fact',text:'无关人物站在门口。',sources:[0]}]}},{castNames:['无关人物']})
  assert.deepEqual(unresolved.calls.map(c=>c.stage),['compose','revise','recheck'])
  assert.ok(unresolved.calls[1].payload.issues.some(issue=>issue.includes('无关人物')))
})
