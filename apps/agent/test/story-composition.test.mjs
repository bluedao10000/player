import assert from 'node:assert/strict'
import test from 'node:test'
import {compositionDraftPlan, planStoryComposition, reviewStoryComposition, storyCompositionFeedback, storyCompositionStyleEvidence} from '../src/story-composition.ts'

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
  assert.deepEqual(result.beats.map(({actor,source})=>[actor,source]),plan.beats.map(({actor,source})=>[actor,source]))
  assert.deepEqual(result.conflict,{beats:[0,1]})
  assert.equal(result.ending.mode,'open')
  assert.equal(result.beats[2].identity.source,1)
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
  const short = compositionDraftPlan(await planStoryComposition({...input, phase:async () => local}))
  assert.deepEqual(short.beats,[{source:0,actor:'林',action:lantern.text,transition:'start'}])
  assert.equal(short.ending.mode,'local')
  assert.equal(short.conflict,undefined)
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

test('writer sees the independent actor and action in each thread, never an editorial guess that they meet', async () => {
  const hunter = card('train','林青在山顶架起望远镜，寻找划艇。')
  const shore = card('shore','船工划艇赶往南湾。岸上的人迎上前来。')
  const scene = [hunter,shore]
  const invention = '林青在南湾拦住了船工'
  const proposed = {frame:'pursuit',openingFocus:invention,
    beats:[{source:0,quote:hunter.text,actor:'林青',action:'寻找划艇',transition:'start'},
      {source:1,quote:shore.text,actor:'船工',action:invention,transition:'contrast'}],
    conflict:{beats:[0,1],description:invention,encounter:{source:1,quote:shore.text}},
    ending:{mode:'open',focus:invention},style:{pace:'quick',register:'direct'}}
  const result = await planStoryComposition({question:'把两边的行动讲给我听。',language:'zh',context:{},cards:scene,
    primaryIds:[hunter.id],phase:stage=>{assert.equal(stage,'story-plan');return proposed}})
  assert.ok(result)
  const outline = compositionDraftPlan(result)
  assert.deepEqual(outline.conflict,{beats:[0,1]})
  assert.deepEqual(outline.beats[1],{source:1,actor:'船工',action:'船工划艇赶往南湾。',transition:'contrast'})
  assert.equal(JSON.stringify(outline).includes(invention),false)
  assert.equal(JSON.stringify(result).includes(invention),false)
  assert.equal(outline.openingFocus,undefined)
})

test('references to both names in one place need actual interaction; a directly reported meeting can be used', async () => {
  const left = card('left','姚欣打听去西站的路。')
  const right = card('right','守卫独自走向西站。')
  for (const [text,observed] of [['姚欣和守卫各自前往西站，两人尚未见面。',false],['姚欣在站门口遇见守卫，两人交谈了几句。',true]]) {
    const shared = card('meeting',text)
    const proposed = {frame:'confrontation',beats:[
      {source:0,quote:left.text,actor:'姚欣',action:'打听去西站的路',transition:'start'},
      {source:1,quote:right.text,actor:'守卫',action:'走向西站',transition:'contrast'}],
      conflict:{beats:[0,1],encounter:{source:2,quote:text}},ending:{mode:'resolve'},style:{pace:'steady',register:'direct'}}
    const stages = []
    const result = await planStoryComposition({question:'讲讲两条线。',language:'zh',context:{},cards:[left,right,shared],
      primaryIds:[left.id],phase:(stage,instructions,role,payload)=>{
        stages.push(stage)
        if (stage==='story-plan') return proposed
        assert.equal(role,'verifier')
        assert.deepEqual(payload.actors,['姚欣','守卫'])
        assert.deepEqual(payload.source,{index:2,text})
        return observed ? {observed:true,action:'遇见守卫'} : {observed:false}
      }})
    assert.deepEqual(stages,['story-plan','story-plan-encounter'])
    assert.deepEqual(compositionDraftPlan(result).conflict.encounter,observed ? {source:2,quote:text} : undefined)
  }
})

test('an unbound named group in a hook remains an arc error without a plan', async () => {
  const alone = card('upper','侦察队朝东岭赶去，寻找失踪的旅客。')
  const local = card('lower','旅客抵达东岭时，有人拦住旅客。')
  const text = '赶往东岭的侦察队终于拦住了旅客，他们能问出消息吗？'
  const result = await reviewStoryComposition({stage:'verify',question:'用一个问题收尾。',language:'zh',
    items:[{type:'hook',text,cardIds:[alone.id,local.id]}],cards:[alone,local],phase:(_s,i,_r,p)=>{
      assert.equal(p.storyPlan,undefined)
      assert.match(i,/仅写同地、同时或追寻同一对象不支持这个合并/u)
      return {checks:{...allPass,arc:false},issues:[{dimension:'arc',segment:0,excerpt:'侦察队终于拦住了旅客',
        sources:[{source:1,quote:local.text}],revision:'拦人的一方未具名，保留两路行动。'}]}
    }})
  assert.equal(result.status,'revise')
  assert.equal(result.issues[0].dimension,'arc')
})

test('a recovered local outline keeps its primary action and last grounded outcome within the selected passage', async () => {
  const bridge = card('one','陶宁走到桥头。')
  const guard = card('two','守桥人拦住陶宁。')
  const last = card('three','陶宁出示通行证。守桥人最终升起横杆。')
  const excluded = card('four','此后的下落属于另一章。',{position:4})
  const pool = [bridge,guard,last,excluded]
  const proposed = {frame:'broken',beats:[
    {source:0,quote:bridge.text,actor:'陶宁',action:'走到桥头',transition:'start'},
    {source:2,quote:'陶宁出示通行证。',actor:'陶宁',action:'出示通行证',transition:'continue'},
    {source:1,quote:guard.text,actor:'守桥人',action:'拦住陶宁',transition:'backstory'},
    {source:2,quote:'守桥人最终升起横杆。',actor:'守桥人',action:'升起横杆',transition:'turn'},
  ]}
  const result = await planStoryComposition({question:'复述桥头这段。',language:'zh',context:{},cards:pool,
    primaryIds:[guard.id],phase:()=>proposed})
  const draft = compositionDraftPlan(result)
  assert.deepEqual(draft.beats.map(b=>b.source),[0,1,2])
  assert.equal(draft.beats.at(-1).action,'升起横杆')
  assert.deepEqual(draft.ending,{mode:'local',known:{source:2,passage:1,quote:'守桥人最终升起横杆。'}})
  assert.ok(!JSON.stringify(draft).includes(excluded.text))
})

test('when a plan stops at an obstacle it still knows the same passage has already resolved it', async () => {
  const cardAtStop = card('crossing','竹筏在窄口搁浅。船工用篙撑开竹筏，驶过窄口。')
  const next = card('beyond','第二天发生另一件事。')
  const proposed = {frame:'local',beats:[{source:0,quote:'竹筏在窄口搁浅。',actor:'竹筏',action:'在窄口搁浅',transition:'start'}],
    ending:{mode:'local'},style:{pace:'steady',register:'direct'}}
  const result = await planStoryComposition({question:'讲这一段开头。',language:'zh',context:{},cards:[cardAtStop,next],
    primaryIds:[cardAtStop.id],phase:()=>proposed})
  assert.deepEqual(compositionDraftPlan(result).ending.known,{source:0,passage:1,quote:'船工用篙撑开竹筏，驶过窄口。'})
})

test('the critic cannot use an outcome or proposed meeting from a source the delivered answer never cited', async () => {
  const planned = await planStoryComposition({...planInput,phase:()=>plan})
  const delivered = [{type:'fact',text:'The gatekeeper sounded the alarm.',cardIds:[cards[0].id]}]
  const verdict = await reviewStoryComposition({...reviewInput,items:delivered,plan:planned,phase:(_s,_i,_r,p)=>{
    assert.equal(p.storyPlan,undefined)
    assert.deepEqual(p.sources.map(s=>s.index),[0])
    return {checks:allPass,issues:[]}
  }})
  assert.equal(verdict.status,'pass')
})


test('an interrupted transaction supplies an in-scope opening and the same passage outcome',async()=>{
  const {sceneEntry}=await import('../src/story-composition.ts')
  const selected=card('gate','药师准备卖出药瓶。价钱还没谈妥，守卫先赶到了。药师带着药瓶脱身了。')
  const other=card('market','随后雨突然停了。')
  const entry=sceneEntry({beats:[{source:0}]},[selected,other])
  assert.equal(entry.interruption,'价钱还没谈妥，守卫先赶到了。')
  assert.equal(entry.preceding,'药师准备卖出药瓶。')
  assert.equal(entry.outcome,'药师带着药瓶脱身了。')
  assert.equal(sceneEntry({beats:[{source:1}]},[selected,{...other,kind:'assertion'}]),undefined)
})


test('the missed turn may come from the next offered passage of the same edition and chapter',async()=>{
  const {sceneEntry}=await import('../src/story-composition.ts')
  const earlier=card('ship','两人坐船去城里。洪文和许玲带着偷来的药同行。',{position:1})
  const later=card('stall','洪文想卖药。价钱还没谈妥，守卫先赶到了。洪文逃脱了。',{position:2})
  const plan={beats:[{source:0}]}
  assert.deepEqual(sceneEntry(plan,[earlier,later]).context,[{source:0,priorDetail:'洪文和许玲带着偷来的药同行。'}])
  assert.equal(sceneEntry(plan,[earlier,{...later,id:'work/1/another/evidence/2'}]),undefined)
  assert.equal(sceneEntry(plan,[earlier,{...later,position:3}]),undefined)
})
