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
      assert.equal(payload.question,options.question ?? question)
      assert.deepEqual(payload.primarySources,[0])
      if (stage!=='direct-revise') assert.deepEqual(payload.sources.map(c=>c.id),(options.cards ?? cards).map(c=>c.id))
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

test('an upper time bound never becomes an exact time, even when the draft restates the correct bound later',async()=>{
  const originals=[
    {...cards[0],text:'警铃响起时，仓库的门已经锁好。'},
    {...cards[1],text:'夜班记录也说明，警铃响起时门已经锁好。'},
  ]
  const wrong={segments:[{type:'fact',text:'守卫趁警铃响起时锁好仓门。可确定响铃时门已经锁好了。',sources:[0]}]}
  const safe={segments:[{type:'fact',text:'到警铃响起时，仓门已经锁好。记录只给出了这个最迟界限。',sources:[0]}]}
  const run=await exercise('recheck',{compose:wrong,revise:safe},{cards:originals})
  assert.deepEqual(run.calls.map(c=>c.stage),['compose','revise','recheck'])
  assert.match(run.calls[1].payload.issues[0],/最迟时点/)
  assert.equal(run.result.answer,safe.segments[0].text)

  const eyewitness={...originals[1],text:'守卫就在警铃响起时锁好仓门。'}
  const corroborated=await exercise('verify',{compose:{segments:[{...wrong.segments[0],sources:[0,1]}]}},{cards:[originals[0],eyewitness]})
  assert.equal(corroborated.calls.at(-1).stage,'verify')
})

test('strips internal numerical citations before verifying the exact visible text, retaining bracketed titles',async()=>{
  const text='小夏把《[7]》交给店员。'
  const run=await exercise('verify',{compose:{segments:[{type:'fact',text:text+' [0][1]',sources:[0,1]}]}})
  expectAnswer(run,'verify',text)
})

test('a time introductory clause cannot conceal an unresolved pronoun in raw excerpt fallback',async()=>{
  const changed=[cards[0],{...cards[1],text:'到达时，他才看到空荡荡的月台。'}]
  const run=await exercise('reject',{sources:{rows:[[0,0],[1,0]]},'excerpt-revise':revised},{cards:changed})
  assert.ok(!run.calls.some(c=>c.stage==='excerpt-check'))
  assert.equal(run.calls.at(-1).stage,'excerpt-recheck')
  assert.equal(run.result,undefined)
})

test('uses a readable edition label for episode numbers, never an evidence locator or ordinal position',async()=>{
  const numbered=cards.map((c,i)=>({...c,source:'https://example.com/episode-3 · Station · Episode 4',position:i+3}))
  const bad={segments:[{type:'fact',text:'第3集讲了候车和卖书。',sources:[0]}]}
  const safe={segments:[{type:'fact',text:'第四集讲了候车和卖书。',sources:[0]}]}
  const run=await exercise('recheck',{compose:bad,revise:safe},{cards:numbered})
  assert.deepEqual(run.calls.map(c=>c.stage),['compose','revise','recheck'])
  assert.match(run.calls[1].payload.issues[0],/集号/)
  assert.equal(run.result.answer,safe.segments[0].text)
})

test('rejects juxtaposing a distinctive later action before an earlier one for an explicit presentation-order request',async()=>{
  const timeline=[{...cards[0],text:'乘客们全都拿出了车票。'},{...cards[1],text:'站长合上厚厚的登记册。'}]
  const wrong={segments:[{type:'fact',text:timeline[1].text+timeline[0].text,sources:[0,1]}]}
  const safe={segments:[{type:'fact',text:timeline[0].text+timeline[1].text,sources:[0,1]}]}
  const run=await exercise('recheck',{compose:wrong,revise:safe},{question:'按叙事顺序讲清车票和登记册的动作。',cards:timeline})
  assert.deepEqual(run.calls.map(c=>c.stage),['compose','revise','recheck'])
  assert.match(run.calls[1].payload.issues[0],/叙事顺序/)
})

test('removing an unsupported aside requires a fresh review of the remaining whole answer and all subquestions', async () => {
  const withAside = {segments:[...revised.segments, {type:'fact',text:'故事发生在第八集。',sources:[0]}]}
  const run = await exercise('shorter-check',{compose:withAside,revise:withAside,recompose:withAside})
  assert.deepEqual(run.calls.map(c=>c.stage),['compose','revise','sources','recompose','shorter-check'])
  assert.equal(run.result.answer,revised.segments.map(p=>p.text).join('\n\n'))
  assert.equal(run.result.answer,run.calls.at(-1).payload.answer)
  assert.equal(run.calls.at(-1).payload.question,question)
})

test('keeps a quoted sentence and detached speaker attribution selectable as one contiguous original excerpt',async()=>{
  const quote='“门口还少一张票。” 站长对着记录单说。'
  const changed=[{...cards[0],text:quote+'乘客递上最后一张票。'},cards[1]]
  const run=await exercise('recomposed-check',{}, {cards:changed})
  const options=run.calls.find(c=>c.stage==='sources').payload.sources[0].passages
  assert.deepEqual(options,[quote,'乘客递上最后一张票。'])
  for(const part of options)assert.ok(changed[0].text.includes(part))
  assert.deepEqual(run.calls.find(c=>c.stage==='recompose').payload.extracts[0].text,quote)
})

test('explicit chronology gets one ordered original-paragraph sequence across objects while citation indexes remain stable',async()=>{
  const changed=[{...cards[0],position:2},{...cards[1],position:1}]
  for(const prompt of ['按叙事顺序，门牌和列车有哪些变化？','把两件事按故事顺序讲清楚。']){
    const run=await exercise('verify',{compose:revised},{cards:changed,question:prompt})
    const guide=run.calls[0].payload.orderGuide
    assert.deepEqual(guide.chapters[0].passages.map(row=>[row.position,row.source]),[[1,1],[2,0]])
    assert.equal(guide.chapters[0].passages[0].text,cards[1].text)
    assert.match(guide.format,/不要按物件分组/)
    assert.equal(run.calls.at(-1).payload.orderGuide,undefined)
  }
})

test('a fact redundantly citing commentary is judged on the original fact alone', async () => {
  const withCommentary = [cards[0],{...cards[1],assertionType:'interpretation'}]
  const compose = {segments:[{type:'fact',text:'晴和明在车站候车。',sources:[1,0]}]}
  const run = await exercise('verify',{compose},{cards:withCommentary})
  assert.deepEqual(run.result.cardIds,[cards[0].id])
  assert.deepEqual(run.calls.at(-1).payload.segments[0].sources,[0])
  assert.equal(run.calls.at(-1).payload.segments[0].cited[0].text,cards[0].text)
})


test('a rejected excerpt with quote-checked facts receives one focused re-edit and full independent verification',async()=>{
  const options={
    cards:[...cards,{...cards[1],id:'w/1/other/evidence/e',text:'另一章里的无关人物。'}],
    context:{chapter:'ch',brief:{facets:[{part:'谁在候车',beats:[{source:0,quote:'晴和明在车站候车。'}]},
      {part:'谁打算卖书',beats:[{source:1,quote:'小夏想把书卖给店员。'}]}]}},
  }
  const run=await exercise('direct-check',{'direct-revise':recovered},options)
  assert.deepEqual(run.calls.map(c=>c.stage),[...stages,'direct-revise','direct-check'])
  assert.deepEqual(run.calls.at(-2).payload.sources.map(s=>s.index),[0,1])
  assert.equal(run.calls.at(-2).payload.evidenceBrief,undefined)
  assert.ok(run.calls.at(-2).payload.issues.includes(issue))
  assert.deepEqual(run.calls.at(-1).payload.segments.map(s=>s.sources),[[0,1]])
  assert.equal(run.result.answer,run.calls.at(-1).payload.answer)
  const rejected=await exercise('reject',{'direct-revise':recovered},options)
  assert.equal(rejected.result,undefined)
  assert.equal(rejected.calls.at(-1).stage,'direct-check')
  const invented=await exercise('direct-check',{'direct-revise':{segments:[{type:'fact',text:'一个猜测。',sources:[0,2]}]}},options)
  assert.equal(invented.result,undefined)
  assert.equal(invented.calls.at(-1).stage,'direct-revise')
})

test('an unbound evidence brief cannot trigger a final direct rewrite',async()=>{
  const run=await exercise('reject',{sources:{rows:[[66,0]]}}, {context:{brief:{facets:[{beats:[{source:0,quote:'并无此句'}]}]}}})
  assert.equal(run.result,undefined)
  assert.equal(run.calls.at(-1).stage,'excerpt-check')
})


test('verified source selections can rescue the answerable portion of a brief that records only an open question',async()=>{
  const run=await exercise('direct-check',{'direct-revise':recovered},{context:{brief:{facets:[{part:'谁打算卖书',beats:[],unresolved:true}]}}})
  assert.equal(run.result.answer,recovered.segments[0].text)
  assert.equal(run.calls.at(-1).stage,'direct-check')
})


test('joint travel evidence cannot be published as two named pilots',async()=>{
  const fact={...cards[0],text:'云舟号驶入海湾，晴和明正追踪失窃的货物。'}
  const compose={segments:[{type:'fact',text:'晴和明是搭档，曾一起驾云舟号追踪失物。',sources:[0]}]}
  const revise={segments:[{type:'fact',text:'晴和明是共同追踪失物的搭档。',sources:[0]}]}
  const run=await exercise('recheck',{compose,revise},{cards:[fact],castNames:['晴','明']})
  assert.deepEqual(run.calls.map(c=>c.stage),['compose','revise','recheck'])
  assert.match(run.calls[1].payload.issues.join(' '),/操作交通工具/)
  assert.equal(run.result.answer,revise.segments[0].text)
})

test('dropping an incidental paragraph from the focused answer requires another complete independent review',async()=>{
  const options={context:{chapter:'ch',brief:{facets:[]}}}
  const focused={segments:[...recovered.segments,{type:'interpretation',text:'这两件事说明了一条惯例。',sources:[1]}]}
  const verdict={approved:false,checks:{identity:true,order:true,support:false,coverage:true},issues:['附加段落没有依据。'],omitSegment:1}
  const overrides={'direct-revise':focused,'direct-check':verdict}
  const run=await exercise('direct-shorter-check',overrides,options)
  assert.equal(run.result.answer,recovered.segments[0].text)
  assert.equal(run.calls.at(-1).payload.answer,run.result.answer)
  assert.deepEqual(run.calls.at(-1).payload.segments[0].sources,[0,1])
  assert.equal((await exercise('none',overrides,options)).result,undefined)
  assert.equal((await exercise('direct-shorter-check',{...overrides,'direct-check':{...verdict,omitSegment:8}},options)).result,undefined)
})

test('editorial reservations can preserve only the exact independently approved narrative', async()=>{
  const text='候车的是晴和明。对街的小夏另有一件事要办，旧书是她准备卖给店员的。'
  for (const factualApproval of [true,false]) {
    let inspected
    const result=await wholeAnswer({question:'把这个场景讲给第一次听的人。',language:'zh',context:{chapter:'ch'},cards,
      primaryIds:[cards[0].id],intent:{...intent,mode:'storytelling'},compositionEnabled:true,
      phase:async(stage,_instructions,_role,payload)=>{
        if (stage==='compose') return {segments:[{type:'fact',sources:[0,1],text}]}
        if (stage==='verify-story-critique') return {
          checks:{opening:false,arc:true,originality:true,ending:true,voice:true},
          issues:[{dimension:'opening',segment:0,excerpt:'候车的是晴和明。',sources:[{source:0,quote:'晴和明在车站候车。'}],revision:'可以先从卖书人的行动切入。'}],
        }
        if (stage==='verify') {
          inspected=payload
          return {approved:factualApproval,checks:{identity:factualApproval,coverage:true,order:true,support:true},
            proofs:[{index:0,sources:[0,1]}],issues:factualApproval?[]:['本段仍存在人物归属问题。']}
        }
        return {}
      }})
    assert.equal(inspected?.answer,text)
    assert.ok(inspected.editorialNotes.length)
    if (factualApproval) {
      assert.equal(result?.answer,text)
      assert.deepEqual(result.cardIds,cards.map(c=>c.id))
    } else assert.equal(result,undefined)
  }
})

test('a localized correction preserves every other paragraph and needs a fresh full verdict',async()=>{
  const fixed = {type:'fact',text:'晴和明在等车。',sources:[0]}
  for (const approve of [true,false]) {
    const observed=[]
    const result=await wholeAnswer({question:'谁在候车？',language:'zh',
      context:{brief:{facets:[{beats:[{source:0,quote:'晴和明在车站候车。'}]}]}},cards,primaryIds:[cards[0].id],intent,compositionEnabled:true,
      phase:async(stage,_instructions,role,payload)=>{
        if(stage==='sources') return evidence
        if(stage==='correct-paragraph') {
          assert.deepEqual(payload.segments.map(s=>s.text),revised.segments.map(s=>s.text))
          return {index:0,segment:{...fixed,text:fixed.text+'[0]'}}
        }
        if(role==='renderer') return revised
        const accepted = stage==='corrected-paragraph-check' && approve
        if(stage==='corrected-paragraph-check') {
          observed.push(payload.answer)
          assert.deepEqual(payload.segments.map(s=>s.sources),[[0],[1]])
        }
        return {approved:accepted,checks:{identity:accepted,order:true,coverage:true,support:true},
          proofs:payload.segments.map(({index,sources})=>({index,sources})),issues:accepted?[]:['请核对第一段实际行动。']}
      }})
    const exact = fixed.text+'\n\n'+revised.segments[1].text
    assert.deepEqual(observed,[exact])
    assert.equal(result?.answer,approve ? exact : undefined)
  }
})


test('a personality question paired with an acquisition or use still plans the factual chain',async()=>{
  const seen=[]
  await wholeAnswer({question:'小夏是个怎样的人？这份书稿如何取得、后来如何使用？',language:'zh',context:{},
    cards,primaryIds:[cards[0].id],intent,compositionEnabled:true,phase:async(stage)=>{seen.push(stage);return {}}})
  assert.ok(seen.includes('continuity-plan'))
})

test('variant B skips the narrative composer while keeping continuity and final approval', async () => {
  const calls = []
  const text = '晴和明留在车站。对街的小夏准备把旧书卖给店员。'
  const result = await wholeAnswer({question:'谁在候车？谁打算卖旧书？',language:'zh',context:{chapter:'ch'},cards,
    primaryIds:[cards[0].id],intent:{...intent,mode:'storytelling'},compositionEnabled:true,disableNarrativeComposition:true,
    async phase(stage,_instructions,_role,payload) {
      calls.push(stage)
      if (stage === 'compose') return {segments:[{type:'fact',sources:[0,1],text}]}
      if (stage === 'verify') {
        assert.equal(payload.answer,text)
        return {approved:true,checks:{identity:true,coverage:true,order:true,support:true},proofs:[{index:0,sources:[0,1]}],issues:[]}
      }
      return {}
    },
  })
  assert.equal(result.answer,text)
  assert.ok(calls.includes('continuity-plan'))
  assert.ok(calls.includes('verify'))
  assert.equal(calls.some(stage => stage.startsWith('story-plan') || stage.endsWith('story-critique')),false)
})
