import test from 'node:test'
import assert from 'node:assert/strict'
import { reusesNarration, reusedNarrationAt } from '../src/story-retelling.ts'
import { wholeAnswer } from '../src/story-whole-answer.ts'

const names=['华城铁路办事处','小云','郁舟']
const sources=[
  {id:'w/3/ch/evidence/a',kind:'evidence',assertionType:'fact',title:'白石车站',text:'小云提前赶到华城铁路办事处，发现闸门仍然紧锁，门上贴着“末班后请勿敲门”。'},
  {id:'w/3/ch/evidence/b',kind:'evidence',assertionType:'fact',title:'白石车站',text:'郁舟从窗里递出最后一张车票，车站里响起了第二遍广播；直到此刻，小云才发现票背面印着昨天的日期。'},
]
const fact = text=>({type:'fact',text,cardIds:sources.map(c=>c.id)})
const hook = {type:'hook',text:'她会等到下一班车吗？',cardIds:[sources[0].id]}
const copied=[
  fact('闸门仍然紧锁，门上依然贴着“末班后请勿敲门”。小云早早就赶到了华城铁路办事处。'),
  fact('郁舟从窗里递出最后一张车票；随后车站里响起了第二遍广播。到此刻，她才发现票背面印着昨天的日期。'),hook,
]
const original=[
  fact('能进去的路只有一道闸门，小云来得再早也进不了华城铁路办事处。连敲门都让一行字挡下了：“末班后请勿敲门”。'),
  fact('第二次广播传进耳朵时，车票倒是到手了——郁舟隔着窗给的最后一张。小云把它翻过来，一看日期，昨天的。'),hook,
]
test('copied phrases across edited or reordered sentences still count, while the same grounded actions can be retold',async()=>{
  assert.equal(reusesNarration(copied,sources,names),true)
  assert.equal(reusesNarration(original,sources,names),false)
  const telling={mode:'storytelling',primary:'get_story_events',supporting:[]}
  const wrap=parts=>({segments:parts.map(({type,text})=>({type,text,sources:[0,1]}))})
  const stages = []
  const answer = await wholeAnswer({question:'把车票的故事讲给新读者。',language:'zh',context:{}, cards:sources.map(c=>({...c,evidenceIds:[c.id]})),
    primaryIds:[sources[0].id], intent:telling, castNames:names,
    phase:async(stage,instructions,role,payload)=>{
      stages.push(stage)
      if (stage==='compose') return wrap(copied)
      if (stage==='revise') {
        assert.match(payload.issues.join(' '),/沿用了来源的长词组/)
        return wrap(original)
      }
      return {approved:true,checks:{identity:true,order:true,coverage:true,support:true},issues:[],
        proofs:payload.segments.map(({index,sources})=>({index,sources}))}
    }})
  assert.deepEqual(stages,['compose','revise','recheck'])
  assert.equal(answer.answer,original.map(p=>p.text).join('\n\n'))
})

test('quoted words and names cannot alone make an original retelling look copied, or conceal copied narration',()=>{
  const repeatedName=fact('在华城铁路办事处，名字先把小云引了过来。可到了华城铁路办事处，只有“末班后请勿敲门”在等她。')
  assert.equal(reusesNarration([repeatedName],sources,names),false)
  const bogusQuote=[fact('“郁舟从窗里递出最后一张车票”，“车站里响起了第二遍广播”，“直到此刻，小云才发现票背面印着昨天的日期”。')]
  assert.equal(reusesNarration(bogusQuote,sources,names),true)
  assert.equal(reusesNarration([fact('他们在白石车站等着。')],sources,names),false)
})


test('locates copied prose after an original paragraph for a targeted repair',()=>{
  const draft=[fact('要走出这扇门，光有票可不成。'),fact(sources[1].text)]
  assert.equal(reusedNarrationAt(draft,sources,names),1)
})
