import test from 'node:test'
import assert from 'node:assert/strict'
import {checkCausality} from '../src/story-causality.ts'

const passage = (id,text,kind='evidence')=>({id,text,kind,assertionType:'fact'})
const part = (text,cardIds,type='fact')=>({type,text,cardIds})
const appointment = passage('appointment','巡林员本来准备去北门拿回钥匙。出发前来函说向导被扣留。她提灯去了北门。')
const background = passage('background','扣人的队伍想借向导引出巡林员，但寄来的信里没说这件事。')
const silence = passage('silence','林管和车站曾有往来，所以这次停运牵连了她的旧同事，但林管不肯细说。站长因为她不说而生气。')
const partners = passage('partners','两人平日乘同一班车巡线。')
const form = passage('form','他们始终没有说出旧事。镜头在火车熄灯时插入林管早年离开车站的画面。')
const note = passage('note','堵塞是行车中断的原因。','assertion')
const confirmed = {...note,id:'confirmed',evidenceIds:['archive/record/35']}
const reading = {...confirmed,id:'reading',assertionType:'interpretation'}
const order = {...confirmed,id:'order',text:'线路堵塞。后来行车中断。'}
const cards = new Map([appointment,background,silence,partners,form,note,confirmed,reading,order].map(card=>[card.id,card]))
const run = (question,parts,phase)=>checkCausality('recheck',question,parts,cards,phase)
const proof = (claim,relation,source,quote)=>({claim,relation,source,quote})
const accepted = (i,...proofs)=>({i,ok:true,proofs})
const revise = (i,claim,why)=>({i,ok:false,claim,why})

test('checks everything said to be learned from a message and keeps the original goal distinct',async()=>{
  const claim = '从信里得知向导因自己的旧账被扣留'
  const parts = [part('叙述交代了扣人的队伍想引巡林员出来。',['background']),
    part(`巡林员先要拿回钥匙，${claim}，还是提灯出发。`,['appointment'])]
  const issues = await run('角色后来做了什么？',parts,(stage,instructions,role,{paragraphs})=>{
    assert.equal(stage,'recheck-causality')
    assert.equal(role,'verifier')
    assert.match(instructions,/支配的全部内容/)
    assert.deepEqual(paragraphs,[{i:1,type:'fact',text:parts[1].text,
      sources:[{kind:'evidence',assertionType:'fact',text:appointment.text}]}])
    return {rows:[revise(1,claim,'来函只交代向导被扣留。保留先取钥匙的打算、来函交代的被扣消息和提灯赴约。')]}
  })
  assert.match(issues[0],/第 2 段.*从信里得知.*只交代向导被扣留/)
})

test('a later revelation does not turn rescue into a second confirmed reason for following the earlier plan',async()=>{
  const claim = '取钥匙和去解救向导是已写明的两个动机'
  const parts = [part(`巡林员先打算取钥匙。来函还让她得知向导被扣留。${claim}，两件事的优先级不详。`,['appointment'])]
  const issues = await run('为什么巡林员还是去了北门？',parts,(_stage,instructions)=>{
    assert.match(instructions,/新增、改换或优先/)
    return {rows:[revise(0,claim,'取钥匙是原计划。后来得知向导被扣留并赴约，不足以确定赴约还有解救向导的动机。')]}
  })
  assert.match(issues[0],/取钥匙是原计划/)

  const revised = [part('巡林员原先打算去北门拿回钥匙。她得知向导被扣后仍去了北门，原文没有交代救人是否也是这次行动的目的。',['appointment'])]
  assert.deepEqual(await run('为什么她出发？',revised,()=>({rows:[accepted(0,
    proof('原先打算去北门拿回钥匙','plan',0,'本来准备去北门拿回钥匙'),
    proof('她得知向导被扣','knowledge',0,'来函说向导被扣留'),
    proof('得知向导被扣后仍去了北门','sequence',0,'出发前来函说向导被扣留。她提灯去了北门。'),
    proof('原文没有交代救人是否也是这次行动的目的','limit',0,'她提灯去了北门'))]})),[])
})

test('distinguishes the result an original clause connects to a cause from an adjacent act',async()=>{
  const claim = '林管因过去与车站有往来而拒绝细说'
  const good = '站长因为她不说而生气。'
  const parts = [part('两人可以同车巡线，长期怎样共同生活没有资料。',['partners']),part(`${claim}。${good}`,['silence'])]
  const question = '两人为什么能一起生活，矛盾从何而来？'
  const limit = accepted(0,proof('长期怎样共同生活没有资料','limit',0,'两人平日乘同一班车巡线'))
  const issues = await run(question,parts,(_stage,instructions)=>{
    assert.match(instructions,/A 所以 B，但 C/)
    return {rows:[limit,revise(1,claim,'旧往来解释停运为什么牵连林管的旧同事，出处没有说她为何拒绝细说。')]}
  })
  assert.deepEqual(issues,[`第 2 段的“${claim}”：旧往来解释停运为什么牵连林管的旧同事，出处没有说她为何拒绝细说。`])

  const revised = [parts[0],part('停运牵涉林管的旧同事，她回避谈论旧事。'+good,['silence'])]
  assert.deepEqual(await run(question,revised,()=>({rows:[limit,accepted(1,
    proof('她回避谈论旧事','action',0,'但林管不肯细说'),
    proof('站长因为她不说而生气','cause',0,'站长因为她不说而生气'))]})),[])
})

test('keeps a grounded local reading and a bounded alternative without turning either into a character motive',async()=>{
  const parts = [part('一种读法是，没说出口的旧事和熄灯时才出现的回忆，让这一幕多了些疏离感。',['form'],'interpretation'),
    part('如果她选择留在原处，至少当时不能去北门取回钥匙。',['appointment'],'hypothesis')]
  assert.deepEqual(await run('为什么这一幕让人觉得疏离？她当时还有什么选择？',parts,()=>({rows:[
    accepted(0,proof('让这一幕多了些疏离感','reading',0,form.text)),
    accepted(1,proof('如果她选择留在原处','hypothesis',0,'本来准备去北门拿回钥匙')),
  ]})),[])
})

test('an explicit causal statement in a cited fact assertion can pass without exposing its underlying text',async()=>{
  const claim = '堵塞导致行车中断'
  const issues = await run('发生了什么？',[part(claim,['confirmed'])],(_stage,instructions,_role,{paragraphs})=>{
    assert.match(instructions,/分别核对原因和结果的主体、对象、时点和强度/)
    assert.deepEqual(paragraphs[0].sources,[{
      kind:'assertion',assertionType:'fact',text:confirmed.text,evidenceIds:confirmed.evidenceIds,
    }])
    return {rows:[accepted(0,proof(claim,'cause',0,confirmed.text))]}
  })
  assert.deepEqual(issues,[])
})

test('cause proofs reject interpretation and ungrounded assertions, even if the quote is present',async()=>{
  const claim = '堵塞导致行车中断'
  for (const source of [note,reading]) {
    const issues = await run('发生了什么？',[part(claim,[source.id])],()=>({rows:[accepted(0,proof(claim,'cause',0,source.text))]}))
    assert.match(issues[0],/引用明确连起原因与结果的作品原文或有原文依据的已审事实断言/)
  }
})

test('cause proofs check the verbatim quote against the same paragraph’s citations',async()=>{
  const claim = '堵塞导致行车中断'
  const parts = [part(claim,['confirmed']),part('他们后来没有说话。',['silence'])]
  for (const quote of ['堵塞造成了行车中断','站长因为她不说而生气']) {
    assert.notDeepEqual(await run('发生了什么？',parts,()=>({rows:[accepted(0,proof(claim,'cause',0,quote))]})),[])
  }
})

test('a fact assertion about adjoining events still requires a separate causal link',async()=>{
  const claim = '堵塞导致行车中断'
  const issues = await run('为什么行车中断？',[part(claim,['order'])],(_stage,instructions)=>{
    assert.match(instructions,/两个事件相继出现/)
    return {rows:[revise(0,claim,'所引断言只交代堵塞之后行车中断，没有写明中断的原因。')]}
  })
  assert.match(issues[0],/没有写明中断的原因/)
})

test('a neutral sequence does not incur an extra verifier call',async()=>{
  const parts = [part('The ranger already planned to go to the gate. Later she went there.',['appointment'])]
  assert.deepEqual(await run('What happened in order?',parts,()=>assert.fail('neutral chronology')),[])
})

test('incomplete, duplicate and unsupported review rows do not approve a candidate',async()=>{
  const claim = 'The letter motivated the ranger to go.'
  const parts = [part(claim,['appointment']),part('The two patrol together.',['partners'])]
  const valid = accepted(0,proof(claim,'sequence',0,'她提灯去了北门'))
  for (const report of [null,{rows:[valid]}, {rows:[valid,valid]}, {rows:[valid,accepted(1)]},
    {rows:[{i:0,ok:false,claim:'the ranger changed her reason',why:'The source has no such statement.'},valid]}]) {
    assert.notDeepEqual(await run('Why did she go?',parts,()=>report),[])
  }
})

test('a malformed quotation can be reviewed against numbered immutable sentences',async()=>{
  const stages = []
  const parts = [part('她得知向导被扣留。她还是提灯去了北门。',['appointment'])]
  const verdict = await run('她为什么仍然出门？',parts,(stage,_instructions,_role,{paragraphs})=>{
    stages.push(stage)
    if (stages.length===1) return {rows:[accepted(0,proof('她得知向导被扣留','knowledge',0,'来信，…扣留'))]}
    assert.equal(paragraphs[0].sources[0].sentences[1],'出发前来函说向导被扣留。')
    return {rows:[accepted(0,{claimSentence:0,relation:'knowledge',source:0,sourceSentence:1},
      {claimSentence:1,relation:'action',source:0,sourceSentence:2})]}
  })
  assert.deepEqual(stages,['recheck-causality','recheck-causality-proof'])
  assert.deepEqual(verdict,[])
})
