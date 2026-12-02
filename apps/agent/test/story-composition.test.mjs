import assert from 'node:assert/strict'
import test from 'node:test'
import {planStoryComposition, reviewStoryComposition, storyCompositionFeedback, storyCompositionStyleEvidence} from '../src/story-composition.ts'

function card(anchor, text, extra = {}) {
  const id = `work/1/bridge/evidence/${anchor}`
  return {id, kind:'evidence', position:({'alarm':1,'packet':2,'departure':3}[anchor]), title:anchor, text, domain:'story', assertionType:'fact', predicate:'event', evidenceIds:[id], ...extra}
}

const cards = [
  card('alarm', 'The gatekeeper pulled the alarm to stop the wagon.'),
  card('packet', 'Inez was on the wagon with a packet for the coast.'),
  card('departure', 'At the third bell, she cut the towline.'),
  card('reading', 'The packet could stand for the promises that outlive the journey.', {assertionType:'interpretation'}),
  card('style', 'The paragraph reveals the packet before it explains its destination.', {domain:'style', predicate:'narrative'}),
]
const question = 'Tell a new reader how this opens and leave something to find out.'
const plan = {
  frame:'pursuit', openingFocus:'Begin on the wagon and introduce the alarm through its opposing purpose.',
  beats:[
    {source:1, quote:'Inez was on the wagon with a packet for the coast.', actor:'Inez', action:'Travel with the packet', transition:'start'},
    {source:0, quote:'The gatekeeper pulled the alarm to stop the wagon.', actor:'The gatekeeper', action:'Sound the alarm to stop the wagon', transition:'contrast'},
    {source:2, quote:'At the third bell, she cut the towline.', actor:'Inez', action:'Cut the towline', transition:'turn',
      identity:{source:1, quote:'Inez was on the wagon'}},
  ],
  conflict:{beats:[0,1], description:'A packet is bound for the coast, while the gatekeeper tries to stop the wagon carrying it.'},
  ending:{mode:'open', focus:'Whether the wagon can get the packet out of reach of the gatekeeper.'},
  style:{pace:'quick', register:'direct'},
}

const planInput = {question, language:'en', cards, primaryIds:[cards[0].id], context:{chapter:'bridge'}}

test('plans a contrast in narration order using fact anchors and a separate antecedent', async () => {
  const result = await planStoryComposition({...planInput, phase:async (stage, instructions, role, payload) => {
    assert.equal(stage, 'story-plan')
    assert.equal(role, 'renderer')
    assert.match(instructions, /不能偷用后面的结果/u)
    assert.deepEqual(payload.primarySources, [0])
    assert.deepEqual(payload.sources.map(source => source.index), [0, 1, 2])
    assert.equal(payload.storyStyleEvidence.observations[0].scope, 'chapter')
    assert.equal(payload.storyStyleEvidence.observations[0].dimension, 'narrative')
    assert.equal(payload.storyStyleEvidence.sources[0].index, 4)
    return plan
  }})
  assert.deepEqual(result, plan)
})

test('validates the plan against literal facts and rejects an unanchored action subject', async () => {
  for (const alter of [
    draft => { draft.beats[0].quote = 'Inez climbed onto the wagon' },
    draft => { delete draft.beats[2].identity },
    draft => { draft.beats[2].identity = {source:3, quote:'The packet could stand for the promises'} },
    draft => { draft.conflict.beats = [0,0] },
    draft => { draft.style = {pace:'quick', register:'with a soundtrack'} },
  ]) {
    const invalid = structuredClone(plan)
    alter(invalid)
    const result = await planStoryComposition({...planInput, phase:async () => invalid})
    assert.ok(!result || result.frame === 'local')
    if (result) assert.ok(result.beats.every(b=>cards[b.source].text.includes(b.quote)))
    assert.ok(!result?.conflict)
  }
  assert.equal(await planStoryComposition({...planInput, primaryIds:[cards[2].id], phase:async () => ({...plan, beats:plan.beats.slice(0,2)})}), undefined)
})

test('a single supported action can be planned as a local scene', async () => {
  const lantern = card('lamp', '林取下门口的油灯。')
  const local = {frame:'local', openingFocus:'从取灯的动作切入。',
    beats:[{source:0, quote:'林取下门口的油灯。', actor:'林', action:'取下油灯', transition:'start'}],
    ending:{mode:'local', focus:'停在取灯这一处动作。'}, style:{pace:'steady', register:'restrained'}}
  const input = {question:'把这一幕讲给新读者。', language:'zh', context:{}, cards:[lantern], primaryIds:[lantern.id]}
  assert.deepEqual(await planStoryComposition({...input, phase:async () => local}), local)
  const invented = {...local, ending:{mode:'open', focus:'为什么夜里会出现追兵？'}}
  assert.equal((await planStoryComposition({...input, phase:async () => invented})).ending.mode,'local')
  assert.equal(await planStoryComposition({...input, cards:[cards[4]], primaryIds:[cards[4].id], phase:async () => assert.fail('style is no plot source')}), undefined)
  assert.equal(storyCompositionStyleEvidence([lantern]), undefined)
})

const items = [
  {type:'fact', text:'The gatekeeper set off the alarm to halt the wagon. Inez was riding with a parcel headed for the coast.', cardIds:[cards[0].id,cards[1].id]},
  {type:'hook', text:'What happens next?', cardIds:[cards[0].id]},
]
const allPass = {opening:true, arc:true, originality:true, ending:true, voice:true}
const failed = {checks:{...allPass, originality:false, ending:false}, issues:[
  {dimension:'originality', segment:0, excerpt:'The gatekeeper set off the alarm to halt the wagon.', sources:[{source:0, quote:cards[0].text}],
    revision:'Pair the gatekeeper’s attempt to stop the wagon with the destination of the packet instead of repeating each line separately.'},
  {dimension:'ending', segment:1, excerpt:'What happens next?', sources:[{source:1, quote:'a packet for the coast'}],
    revision:'Tie the open question to the packet and the attempt to stop its wagon.'},
]}
const reviewInput = {stage:'verify', question, language:'en', items, cards}

test('the composition critic reads even without a plan and returns exact evidence for revision', async () => {
  const review = await reviewStoryComposition({...reviewInput, phase:async (stage, instructions, role, payload) => {
    assert.equal(stage, 'verify-story-critique')
    assert.equal(role, 'verifier')
    assert.equal(payload.storyPlan, undefined)
    assert.equal(payload.storyStyleEvidence, undefined)
    assert.match(instructions, /逐句对齐/u)
    assert.deepEqual(payload.sources.map(source => source.index), [0, 1])
    assert.deepEqual(payload.segments.map(segment => segment.sources), [[0, 1], [0]])
    return failed
  }})
  assert.deepEqual(review, {status:'revise', issues:failed.issues})
  assert.equal(storyCompositionFeedback(review.issues, 'en')[1], 'In paragraph 2, revise “What happens next?”. The cited text reads [1] “a packet for the coast”. Tie the open question to the packet and the attempt to stop its wagon.')
  assert.match(storyCompositionFeedback(review.issues, 'zh')[0], /第 1 段/u)
})

test('incomplete checks, changed quotes and uncited sources yield a retryable review', async () => {
  for (const alter of [
    draft => { delete draft.checks.opening },
    draft => { draft.issues.pop() },
    draft => { draft.issues[0].excerpt = 'The gatekeeper tugged a bell.' },
    draft => { draft.issues[0].sources[0].quote = 'The gatekeeper set off the alarm.' },
    draft => { draft.issues[0].sources[0] = {source:2, quote:cards[2].text} },
  ]) {
    const invalid = structuredClone(failed)
    alter(invalid)
    assert.deepEqual(await reviewStoryComposition({...reviewInput, phase:async () => invalid}), {status:'unavailable', issues:[]})
  }
  const rewritten = [{type:'fact', text:'The gatekeeper’s alarm was meant to stop a wagon carrying Inez and a packet bound for the coast.', cardIds:[cards[0].id,cards[1].id]}]
  assert.deepEqual(await reviewStoryComposition({...reviewInput, items:rewritten, phase:async () => ({checks:allPass, issues:[]})}), {status:'pass', issues:[]})
})

test('a named antecedent from another chapter cannot ground a pronoun in the plan',async()=>{
  const unrelated=cards.map((c,i)=>i===1 ? {...c,id:'work/1/other/evidence/packet'} : c)
  const result=await planStoryComposition({...planInput,cards:unrelated,phase:async()=>plan})
  assert.equal(result.frame,'local')
  assert.ok(!result.beats.some(b=>b.source===2))
})

test('repairs an omitted pronoun binding with exact passage indexes before sending the plan to the writer',async()=>{
  const stages=[]
  const result=await planStoryComposition({...planInput,phase:async(stage)=>{
    stages.push(stage)
    const next=structuredClone(plan)
    if(stage==='story-plan') delete next.beats[2].identity
    else next.beats[2].identity={source:1,passage:0}
    return next
  }})
  assert.deepEqual(stages,['story-plan','story-plan-repair'])
  assert.equal(result.frame,'pursuit')
  assert.equal(result.beats[2].identity.quote,cards[1].text)
})
