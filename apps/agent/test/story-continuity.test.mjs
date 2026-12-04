import assert from 'node:assert/strict'
import test from 'node:test'
import { checkStoryContinuity, makeStoryContinuityPlan } from '../src/story-continuity.ts'

function passage(position, text, chapter = 'first-watch') {
  const id = 'archive/1/' + chapter + '/evidence/' + position
  return {id, kind:'evidence', position, text, title:'记载 ' + position, evidenceIds:[id], assertionType:'fact'}
}

function fact(text, ...cards) {
  return {type:'fact',text,cardIds:cards.map(card=>card.id)}
}

const hidden = '霜后的继承人'
const noCall = () => assert.fail('an unnecessary model audit was submitted')

test('plans the acquisition context, use, and unknown method as distinct obligations', async () => {
  const question = '钥匙是如何取得、后来如何使用？'
  const conflict = passage(1,'程越赶到码头。余舟突然袭击程越，沈青挡在两人中间。船开走时，程越已经拿走了钥匙。')
  const later = passage(2,'程越用那把钥匙打开了仓房。')
  const cards = [conflict,later]
  const rows = [
    {part:'如何取得',kind:'before',source:0,quote:'余舟突然袭击程越',action:'突然袭击',actor:'余舟'},
    {part:'如何取得',kind:'before',source:0,quote:'沈青挡在两人中间',action:'挡在两人中间',actor:'沈青'},
    {part:'如何取得',kind:'action',source:0,quote:'船开走时，程越已经拿走了钥匙',action:'已经拿走了钥匙',actor:'程越'},
    {part:'后来如何使用',kind:'use',source:1,quote:'程越用那把钥匙打开了仓房',action:'打开了仓房',actor:'程越'},
  ]
  const limits = [{part:'如何取得',source:0,quote:'船开走时，程越已经拿走了钥匙',detail:'什么时候下手、具体怎么拿到钥匙'}]
  const names = ['程越','余舟','沈青',hidden]
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[conflict.id],castNames:names,
    phase:(stage,instructions,role,payload)=>{
      assert.equal(stage,'continuity-plan')
      assert.deepEqual(payload.castNames,['程越','余舟','沈青'])
      assert.deepEqual(payload.primarySources,[0])
      return {events:[...rows,{...rows[0],quote:'编造的引文'}],limits}
    },
  })
  assert.deepEqual(plan.events.map(row=>[row.kind,row.action,row.actor]), rows.map(row=>[row.kind,row.action,row.actor]))
  assert.deepEqual(plan.limits.map(row=>row.detail), [limits[0].detail])

  const first = '船离开前程越已拿到钥匙，具体何时动手、怎么拿到不详。'
  const last = '后来程越拿钥匙打开仓房。'
  const actualFirst = '余舟先袭击了程越，沈青随即隔开两人。' + first
  const covering = (index, segment, text, source = 0, quote = conflict.text) =>
    ({index,status:'covered',segment,text,source,quote})
  const report = withContext=>({
    coverage:[
      ...(withContext ? [covering(0,0,'余舟先袭击了程越'),covering(1,0,'沈青随即隔开两人')] :
        [{index:0,status:'missing'},{index:1,status:'missing'}]),
      covering(2,0,'船离开前程越已拿到钥匙'),
      covering(3,1,last,1,later.text),
      covering(4,0,'具体何时动手、怎么拿到不详'),
    ],
    identity:[],omissions:[],
  })
  const input = {question,cards,castNames:names,plan,stage:'verify'}
  const bad = await checkStoryContinuity({...input,items:[fact(first,conflict),fact(last,later)],
    phase:(stage,instructions,role,payload)=>{
      assert.equal(stage,'verify-continuity')
      assert.equal(payload.castNames.includes(hidden),false)
      assert.deepEqual(payload.segments[1].cited,[1])
      return report(false)
    },
  })
  assert.equal(bad.issues.length,2)
  assert.match(bad.issues[0],/余舟：突然袭击/u)
  assert.match(bad.issues[1],/沈青：挡在两人中间/u)
  const good = await checkStoryContinuity({...input,items:[fact(actualFirst,conflict),fact(last,later)],phase:()=>report(true)})
  assert.deepEqual(good,{issues:[]})
})

test('checks the reason for the prior outcome and the immediate reason for defying the rule', async () => {
  const question = '禁令为什么反而导致合唱者通过？'
  const first = passage(1,'孟琴先判三人不通过，原因是三人各唱各的。她给了重考机会，要求不得借出乐谱。')
  const next = passage(2,'谷白仍把乐谱递给纪禾，让他能及时跟上进度。谷白说，纪禾是他们的同伴。')
  const final = passage(3,'孟琴听出三人已经彼此配合，这才判定他们通过。')
  const cards = [first,next,final]
  const rows = [
    {part:question.slice(0,-1),kind:'reason',source:0,quote:'原因是三人各唱各的',action:'各唱各的'},
    {part:question.slice(0,-1),kind:'action',source:1,quote:'谷白仍把乐谱递给纪禾',action:'把乐谱递给纪禾',actor:'谷白'},
    {part:question.slice(0,-1),kind:'result',source:2,quote:'孟琴听出三人已经彼此配合，这才判定他们通过',action:'判定他们通过',actor:'孟琴'},
  ]
  const omittedReason = {part:question.slice(0,-1),kind:'reason',source:1,quote:'让他能及时跟上进度',action:'及时跟上进度'}
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[first.id,final.id],phase:()=>({events:rows,limits:[]})})
  const text = '孟琴先判三人不通过，也不许借出乐谱。谷白还是把谱子借给了纪禾，说他是同伴。孟琴因他们彼此配合让他们通过。'
  const result = await checkStoryContinuity({question,cards,items:[fact(text,...cards)],plan,stage:'verify',
    phase:()=>({coverage:[
      {index:0,status:'missing'},
      {index:1,status:'covered',segment:0,text:'谷白还是把谱子借给了纪禾',source:1,quote:rows[1].quote},
      {index:2,status:'covered',segment:0,text:'孟琴因他们彼此配合让他们通过',source:2,quote:rows[2].quote},
    ],identity:[],omissions:[omittedReason,{...omittedReason,quote:'原文并不存在的原因'}]}),
  })
  assert.equal(result.issues.length,2)
  assert.match(result.issues[0],/理由“各唱各的”/u)
  assert.match(result.issues[1],/理由“及时跟上进度”/u)
})

test('rejects purported coverage when the paragraph never uses the cited action or only states a gap', async () => {
  const question = '火灾是如何发生的？'
  const start = passage(1,'柴房的灯被沈青碰倒了。')
  const finish = passage(2,'柴房烧了起来，幸好雨水压住火势。')
  const cards = [start,finish]
  const events = [{part:'如何发生',kind:'action',source:0,quote:start.text,action:'碰倒了',actor:'沈青'}]
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[start.id],phase:()=>({events})})
  const phrase = '具体过程原文没有说。'
  const input = {question,cards,plan,stage:'verify',items:[fact(phrase,start),fact('柴房烧了起来。',finish)]}
  for (const row of [
    {segment:0,text:phrase,source:0,quote:start.text},
    {segment:1,text:'柴房烧了起来',source:0,quote:start.text},
    {segment:0,text:'沈青碰倒灯',source:0,quote:start.text},
  ]) {
    const result = await checkStoryContinuity({...input,phase:()=>({coverage:[{index:0,status:'covered',...row}],identity:[],omissions:[]})})
    assert.match(result.issues[0],/碰倒了/u)
  }
})

test('binds overt and omitted subjects to what a reader can carry across clauses and paragraphs', async () => {
  const earlier = passage(4,'顾遥在钟塔里和警卫交手，随后被撞出栏杆。')
  const later = passage(5,'落地时，他听见怀表的铃声。')
  const other = passage(2,'苏远一直没有向顾遥提到手伤。')
  const castNames = ['顾遥','苏远','警卫']
  const config = {question:'有哪些证据？',cards:[earlier,later,other],castNames,stage:'verify',phase:noCall}
  for (const items of [
    [fact('顾遥跟警卫交手。',earlier),fact('苏远没提过手伤；随后被撞出栏杆。',other,earlier)],
    [fact('顾遥跟警卫交手，苏远没提过手伤。',earlier,other),fact('落地时，他听见怀表的铃声。',later)],
    [fact('苏远一直没有向顾遥提到手伤；钟塔交手被撞出栏杆后，落地时他听见怀表的铃声。',other,earlier,later)],
  ]) {
    const bad = await checkStoryContinuity({...config,items})
    assert.match(bad.issues[0],/苏远.*顾遥/u)
    assert.equal(bad.invalidSegment,items.length-1)
  }
  for (const items of [
    [fact('顾遥在钟塔里和警卫交手，随后被撞出栏杆。落地时，他听见怀表的铃声。',earlier,later)],
    [fact('顾遥跟警卫交手，随后被撞出栏杆。',earlier),fact('落地时，他听见怀表的铃声。',later)],
    [fact('苏远没提手伤。顾遥与警卫在钟塔交手，随后被撞出栏杆。',other,earlier),fact('落地时，他听见怀表的铃声。',later)],
  ]) assert.deepEqual(await checkStoryContinuity({...config,items}),{issues:[]})
})

test('only accepts actor anchors from the same source or immediately preceding source in the same chapter', async () => {
  const question = '旅客如何离开的？'
  const earlier = passage(2,'雪停后，罗池独自来到河湾。')
  const later = passage(3,'他趁雾撑船离开。')
  const beforeThat = passage(1,'贺羽在看守仓库。')
  const different = passage(2,'陈湄独自来到河湾。','other-chapter')
  const cards = [earlier,later,beforeThat,different]
  const row = {part:'如何离开',kind:'action',source:1,quote:later.text,action:'撑船离开'}
  function plan(actor, actorSource, actorQuote) {
    return makeStoryContinuityPlan({question,cards,primaryIds:[later.id],phase:()=>({events:[{...row,actor,actorSource,actorQuote}]})})
  }
  assert.equal((await plan('罗池',0,earlier.text)).events[0].actor,'罗池')
  assert.equal((await plan('贺羽',2,beforeThat.text)).events[0].actor,undefined)
  assert.equal((await plan('陈湄',3,different.text)).events[0].actor,undefined)
  assert.equal((await plan(hidden,0,earlier.text)).events[0].actor,undefined)
})

test('simple questions skip planning and an empty or unusable plan leaves whole-answer review available', async () => {
  const cards = [passage(1,'阿盈在灯塔工作。')]
  const items = [fact('阿盈在灯塔工作。',...cards)]
  const question = '阿盈在哪里工作？'
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[cards[0].id],phase:noCall})
  assert.deepEqual(plan,{events:[],limits:[]})
  assert.deepEqual(await checkStoryContinuity({question,cards,items,plan,stage:'verify',phase:noCall}),{issues:[]})
  const invalid = await makeStoryContinuityPlan({question:'阿盈是如何到达的？',cards,primaryIds:[cards[0].id],phase:()=>({events:[{source:3}]})})
  assert.deepEqual(invalid,{events:[],limits:[]})
})

test('treats subjects embedded under a reported action as distinct from the subject of that action', async () => {
  const rescue = passage(1,'车夫已经被周勤抓住，从此失了消息。')
  const report = passage(2,'许菲得到消息，得知车夫已被周勤抓住。')
  const items = [fact('许菲得到消息，得知车夫已被周勤抓住。',rescue,report)]
  const result = await checkStoryContinuity({question:'许菲得知什么？',cards:[rescue,report],items,
    castNames:['车夫','周勤','许菲'],stage:'verify',phase:noCall})
  assert.deepEqual(result,{issues:[]})
})

test('preserves distinct events using the same verb in one source', async () => {
  const question = '物件是如何送回的？'
  const source = passage(2,'方菱把铜钥匙交给船工。周立把附信交给守门人。')
  const events = [
    {part:'如何送回',kind:'action',source:0,quote:'方菱把铜钥匙交给船工',action:'交给',actor:'方菱'},
    {part:'如何送回',kind:'action',source:0,quote:'周立把附信交给守门人',action:'交给',actor:'周立'},
  ]
  const plan = await makeStoryContinuityPlan({question,cards:[source],primaryIds:[source.id],
    phase:()=>({events:[...events,events[0]]})})
  assert.deepEqual(plan.events.map(({actor})=>actor),['方菱','周立'])
})

test('matches a shorter independent quotation to the same required action, not an unrelated sentence', async () => {
  const question = '程越如何取得钥匙？'
  const card = passage(1,'程越迅速拿走了门口的钥匙。随后一扇门关上了。')
  const row = {part:'如何取得钥匙',kind:'action',source:0,quote:'程越迅速拿走了门口的钥匙。',action:'迅速拿走了门口的钥匙'}
  const plan = await makeStoryContinuityPlan({question,cards:[card],primaryIds:[card.id],phase:()=>({events:[row]})})
  const text = '程越很快拿走了门口的钥匙。'
  const check = quote=>checkStoryContinuity({question,cards:[card],items:[fact(text,card)],plan,stage:'verify',
    phase:()=>({coverage:[{index:0,status:'covered',segment:0,text,source:0,quote}],identity:[],omissions:[]})})
  assert.deepEqual(await check('拿走了门口的钥匙。'),{issues:[]})
  assert.equal((await check('一扇门关上了')).issues.length,1)
})

test('an editorial reading cannot become a required action, motive, or missing source boundary', async () => {
  const question = '她为何关门？'
  const original = passage(1,'栾青把门关上了。')
  const reading = {...passage(2,'一种读法是她害怕失去信任。'),kind:'assertion',assertionType:'interpretation'}
  const cards = [original,reading]
  const event = {part:'为何关门',kind:'action',source:0,quote:original.text,action:'关上了'}
  const speculation = {part:'为何关门',kind:'reason',source:1,quote:reading.text,action:'害怕失去信任'}
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[reading.id,original.id],phase:(_s,_i,_r,p)=>{
    assert.deepEqual(p.sources.map(source=>source.index),[0])
    return {events:[event,speculation],limits:[{...speculation,detail:'还需要解释她为何害怕'}]}
  }})
  assert.deepEqual(plan.events.map(row=>row.source),[0])
  assert.deepEqual(plan.limits,[])
  const result = await checkStoryContinuity({question,cards,plan,items:[fact(original.text,original)],stage:'verify',
    phase:()=>({coverage:[{index:0,status:'covered',segment:0,text:original.text,source:0,quote:original.text}],
      omissions:[speculation],identity:[]})})
  assert.deepEqual(result,{issues:[]})
})

test('a question challenging an inference skips the event ledger, and compound event questions still run it', async () => {
  const question = '为什么不能把门这次没上锁解释成这里无须锁门？'
  const cards = [passage(1,'栾青拿着包，推开了没锁的门。')]
  const items = [fact('这一回门没锁。原文没有说明此处有无锁门的规定。',...cards)]
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[cards[0].id],phase:noCall})
  assert.deepEqual(plan,{events:[],limits:[]})
  assert.deepEqual(await checkStoryContinuity({question,cards,items,plan,stage:'verify',phase:noCall}),{issues:[]})
  let submitted = false
  await makeStoryContinuityPlan({question:question+'她后来如何进入仓库？',cards,primaryIds:[cards[0].id],
    phase:()=>{submitted=true;return {events:[]}}})
  assert.ok(submitted)
})

test('reads both original scenes in order and can catch an omitted payoff independently of the plan', async () => {
  const opening = passage(1,'守桥人在桥栏上系了一条红布，闸门一直关着。')
  const middle = passage(2,'修理班来到了桥头。')
  const end = passage(3,'工人拆下警示牌，闸门升了起来。守桥人把红布解下来。')
  const cards = [end,opening,middle]
  for (const question of ['红布的首尾照应有什么意味？','桥头重逢前有哪些伏笔？']) {
    const part = question.slice(0,-1)
    const omission = {part,kind:'result',source:0,quote:end.text,action:'闸门升了起来'}
    const inspect = (instructions,payload)=>{
      assert.match(instructions,/不要把时间相邻写成因果/u)
      assert.deepEqual(payload.scenePassages.map(p=>p.source),[1,2,0])
      assert.deepEqual(payload.scenePassages[2].sentences,['工人拆下警示牌，闸门升了起来。','守桥人把红布解下来。'])
    }
    const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[opening.id],phase:(_s,i,_r,p)=>{
      inspect(i,p);return {events:[]}
    }})
    const text = '守桥人开头系红布，结尾解红布。'
    const result = await checkStoryContinuity({question,cards,items:[fact(text,opening,end)],plan,stage:'verify',
      phase:(_s,i,_r,p)=>{inspect(i,p);return {coverage:[],identity:[],omissions:[omission]}}})
    assert.match(result.issues[0],/闸门升了起来/u)
  }
})

test('uses an actually cited alternative fact for a scoped unknown', async () => {
  const question = '她如何取回包裹？'
  const primary = passage(1,'程越抵达时，黄缨已经取回包裹。')
  const neighbor = passage(2,'黄缨手里拿着刚取回的包裹。')
  const cards = [primary,neighbor]
  const plan = {events:[],limits:[{part:'如何取回包裹',index:0,source:0,quote:primary.text,detail:'领取的确切时点'}]}
  const text = '她取回的是那只包裹，但具体的领取时刻，原文都没有写明。'
  const check = source=>checkStoryContinuity({question,cards,plan,stage:'verify',items:[fact(text,neighbor)],
    phase:()=>({coverage:[{index:0,status:'covered',segment:0,text,source,quote:cards[source].text}],identity:[],omissions:[]})})
  assert.deepEqual(await check(1),{issues:[]})
  assert.equal((await check(0)).issues.length,1)
})

test('does not ask a character reading to enumerate unsupported motives; retains an expressly requested unknown', async () => {
  const cards = [passage(1,'孟琴没有回答。她拿起钥匙，给守夜人开了门。')]
  const base = '孟琴的性格如何影响她的选择'
  const requested = '能否确认她开门是出于承诺'
  const question = base+'？'+requested+'？'
  const event = {part:base,kind:'example',source:0,quote:cards[0].text,action:'给守夜人开了门'}
  const limit = {source:0,quote:cards[0].text,detail:'她出于愧疚、自豪还是对守夜人的同情'}
  const explicit = {...limit,part:requested,detail:'她开门是否因为承诺'}
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[cards[0].id],
    phase:()=>({events:[event],limits:[{part:base,...limit},explicit]})})
  assert.deepEqual(plan.events.map(e=>e.action),['给守夜人开了门'])
  assert.deepEqual(plan.limits.map(e=>e.detail),[explicit.detail])
})

test('only allows a reviewer to set aside an unrequested limit, preserving factual and explicit scope obligations', async () => {
  const cards = [passage(1,'她用旧钥匙打开花园的门。')]
  const part = '这把钥匙后来如何使用'
  const question = part+'？'
  const items = [fact(cards[0].text,...cards)]
  const event = {index:0,part,kind:'use',source:0,quote:cards[0].text,action:'打开花园的门'}
  const limit = {index:1,part,source:0,quote:cards[0].text,detail:'此后由谁保管'}
  const why = '读者问使用方法，保管人不属于该问题。'
  function run(p,rows) {
    return checkStoryContinuity({question,cards,items,plan:p,stage:'verify',
      phase:()=>({coverage:rows,identity:[],omissions:[]})})
  }
  const omit = {index:1,part,status:'not-requested',why}
  const cover = {index:0,status:'covered',segment:0,text:cards[0].text,source:0,quote:cards[0].text}
  assert.deepEqual(await run({events:[event],limits:[limit]},[cover,omit]),{issues:[]})
  assert.equal((await run({events:[event],limits:[]},[{...omit,index:0}])).issues.length,1)
  const ask = '能够据此确定全剧的风格吗'
  assert.equal((await run({events:[],limits:[{...limit,index:0,part:ask}]},[{...omit,part:ask,index:0}])).issues.length,1)
})

test('preserves the subject of a reported belief and a later passive when the assertion uses a grounded short name',async()=>{
  const original=passage(1,'露·晨星追查车队，却不知道对方已经被周勤带走，结果反被周勤抓住。')
  const assertion={...passage(2,'露追查车队时并不知道车夫已经被带走。'),kind:'assertion',subject:'tracker',evidenceIds:[original.id]}
  const cards=[original,assertion,passage(3,'许立留在车站。')]
  const read=text=>checkStoryContinuity({question:'当时发生了什么？',cards,castNames:['露·晨星','周勤','许立'],
    items:[fact(text,...cards)],stage:'verify',phase:noCall})
  assert.deepEqual(await read('露追查车队时，并不知车夫已经被周勤带走，结果反被周勤抓住。'),{issues:[]})
  assert.ok((await read('露追查车队。许立赶到，结果反被周勤抓住。')).issues.length)
})

test('checks subject switches in an open reading without requiring every possible illustration',async()=>{
  const first=passage(1,'谢青在港口守夜。温平回到岸上。')
  const second=passage(2,'谢青一直不愿讲旧事。')
  const items=[fact('谢青少谈旧事。',second),fact('温平走到岸边。',first)]
  const answer=await checkStoryContinuity({question:'这段故事的作品风格如何？',cards:[first,second],castNames:['谢青','温平'],
    items,plan:{events:[],limits:[]},examplesOptional:true,stage:'verify',phase:(stage,instructions)=>{
      assert.equal(stage,'verify-continuity')
      assert.match(instructions,/跨段指代/)
      return {coverage:[],identity:[],omissions:[{part:'作品风格如何',kind:'example',source:0,quote:first.text,action:'守夜'}]}
    }})
  assert.deepEqual(answer,{issues:[]})
})

test('an explicitly named opening/closing motif requires the two actions and immediate change, excluding unrelated plot and units', async () => {
  const question = '沙漏开头停住，结尾重新流动，如何呼应？'
  const opening = passage(1,'修理员等在屋外，大门紧闭。沙漏的沙停住了。椅子上还有一袋粉笔。')
  const closing = passage(3,'管家系好围裙。师傅装回齿轮，门闩随之退开。沙漏的细沙重新流了下来。')
  const middle = passage(2,'送货人带着四支粉笔赶来，讲起去年冬天的事。')
  const cards = [opening,closing,middle]
  const event = (source,quote,action,kind='action')=>({source,quote,action,kind,part:'如何呼应'})
  const required = [event(0,'修理员等在屋外，大门紧闭。','大门紧闭','before'),
    event(0,'沙漏的沙停住了。','停住了'),
    event(1,'师傅装回齿轮，门闩随之退开。','装回齿轮','before'),
    event(1,'师傅装回齿轮，门闩随之退开。','门闩随之退开','result'),
    event(1,'沙漏的细沙重新流了下来。','重新流了下来')]
  const bystanders=[event(0,'椅子上还有一袋粉笔。','一袋粉笔'),event(1,'管家系好围裙。','系好围裙'),event(2,middle.text,'带着四支粉笔')]
  function inputs(p) {
    assert.deepEqual(p.motif.windows.map(w=>w.text),['修理员等在屋外，大门紧闭。','沙漏的沙停住了。',
      '师傅装回齿轮，门闩随之退开。','沙漏的细沙重新流了下来。'])
    assert.ok(!JSON.stringify(p.sources).includes('粉笔'))
    assert.ok(!JSON.stringify(p.sources).includes('围裙'))
  }
  const plan = await makeStoryContinuityPlan({question,cards,primaryIds:[opening.id],phase:(_s,_i,_r,p)=>{
    inputs(p)
    return {events:[...bystanders,...required],limits:[{part:'如何呼应',source:1,quote:closing.text,detail:'恢复的速度具体有多快'}]}
  }})
  assert.deepEqual(plan.events.map(e=>e.action),required.map(e=>e.action))
  assert.deepEqual(plan.limits,[])
  const items=[fact('起初大门紧闭，沙粒停在沙漏里。后来师傅装回齿轮，门闩随之退开，细沙又流动起来。',opening,closing)]
  const rows=required.map((e,index)=>({index,status:'covered',segment:0,text:items[0].text,source:e.source,quote:e.quote}))
  const check=coverage=>checkStoryContinuity({question,cards,items,plan,stage:'verify',phase:(_s,_i,_r,p)=>{
    inputs(p);return {coverage,identity:[],omissions:bystanders}
  }})
  assert.deepEqual(await check(rows),{issues:[]})
  for (const missing of [1,2,3,4]) {
    const result=await check(rows.map((row,i)=>i===missing ? {index:i,status:'missing'} : row))
    assert.match(result.issues[0],new RegExp(required[missing].action,'u'))
  }
  const empty=await makeStoryContinuityPlan({question,cards,primaryIds:[opening.id],phase:()=>({events:[]})})
  assert.deepEqual(empty.events.map(e=>e.quote),['修理员等在屋外，大门紧闭。','沙漏的沙停住了。','师傅装回齿轮，门闩随之退开。','沙漏的细沙重新流了下来。'])
})

test('an ambiguous scope, an extra question, and general foreshadowing retain the broad review', async () => {
  const a=passage(1,'红绳扣在门上。'),b=passage(7,'红绳被解开了。')
  for(const [question,cards] of [
    ['红绳开头系住，结尾解开，如何呼应？',[a,{...b,id:b.id.replace('first-watch','another-watch')}]],
    ['红绳开头系住，结尾解开，如何呼应？具体隔了多久？',[a,b]],
    ['重逢场景前有哪些伏笔？',[a,b]],
    ['故事开头和结尾如何呼应？',[a,b]],
  ]) {
    let broad=false
    await makeStoryContinuityPlan({question,cards,primaryIds:[a.id],phase:(_s,_i,_r,p)=>{
      broad=!p.motif && !!p.scenePassages;return {}
    }})
    assert.ok(broad)
  }
})

test('a proven short subject stays within its paragraph citations and requires the cited action context',async()=>{
  const original=passage(1,'雪·晨星追查车队，结果反被守卫抓住。')
  const assertion={...passage(2,'雪追查车队时不知守卫就在附近。'),kind:'assertion',subject:'singer',evidenceIds:[original.id]}
  const normal=passage(6,'周宁来到了岸边。雪停后，她拿走了柜台上的信。')
  const unrelated=passage(8,'周宁守在门口。')
  const cards=[original,assertion,normal,unrelated]
  const read=(text,refs)=>checkStoryContinuity({question:'发生了什么？',cards,
    castNames:['周宁','雪·晨星','守卫'],items:[fact(text,...refs)],stage:'verify',phase:noCall})
  assert.deepEqual(await read(normal.text,[normal]),{issues:[]})
  assert.deepEqual(await read(normal.text,[normal,original,assertion]),{issues:[]})
  assert.deepEqual(await read('周宁读了《雪行》后，她拿走了柜台上的信。',[normal,original,assertion]),{issues:[]})
  assert.deepEqual(await read('雪追查车队时不知对方已察觉，结果反被守卫抓住。',[original,assertion]),{issues:[]})
  for (const refs of [[original,unrelated],[original,assertion,unrelated]]) {
    const wrong=await read('雪追查车队。周宁守在门口，结果反被守卫抓住。',refs)
    assert.ok(wrong.issues.length)
  }
  const switched = '周宁守在门口。雪追查车队，结果反被守卫抓住。'
  assert.deepEqual(await read(switched,[original,assertion,unrelated]),{issues:[]})
  assert.ok((await read(switched,[original,unrelated])).issues.length)
})

test('natural conversational boundary phrasing satisfies continuity limits without legalistic boilerplate', async () => {
  const source = passage(1, '船开走时，程越已经拿走了钥匙。')
  const plan = {
    events: [{ index: 0, part: '如何取得', kind: 'action', source: 0, quote: source.text, action: '已经拿走了钥匙', actor: '程越' }],
    limits: [{ index: 1, part: '如何取得', source: 0, quote: source.text, detail: '具体怎么拿到钥匙' }],
  }
  const natural = '船开走前程越就已经拿到钥匙了，不过看到这一集，剧里还没细说他具体是怎么拿到的。'
  const result = await checkStoryContinuity({
    question: '钥匙是怎么取得的？',
    cards: [source],
    castNames: ['程越'],
    items: [fact(natural, source)],
    plan,
    stage: 'verify',
    phase: () => ({
      coverage: [
        { index: 0, status: 'covered', segment: 0, text: '船开走前程越就已经拿到钥匙了', source: 0, quote: source.text },
        { index: 1, status: 'covered', segment: 0, text: '看到这一集，剧里还没细说他具体是怎么拿到的', source: 0, quote: source.text },
      ],
      identity: [],
      omissions: [],
    }),
  })
  assert.deepEqual(result, { issues: [] })
})
