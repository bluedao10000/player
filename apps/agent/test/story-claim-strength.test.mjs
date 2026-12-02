import test from 'node:test'
import assert from 'node:assert/strict'
import {checkClaimStrength} from '../src/story-claim-strength.ts'

const passage=(id,text)=>({id,text,kind:'evidence',assertionType:'fact'})
const segment=(text,...cardIds)=>({type:'fact',text,cardIds})
const plans=passage('plans','值班员准备封闭月台，乘客上前说明了情况。')
const decision=passage('decision','交谈以后，值班员决定维持原班次。')
const completed=passage('completed','值班员封闭了月台。')
const observation=passage('observation','旅客把旧票放进玻璃盒，没有交还柜台。')
const regulation=passage('regulation','规程规定：一切作废车票须交回柜台。')
const cards=new Map([plans,decision,completed,observation,regulation].map(c=>[c.id,c]))
const run=(parts,callback)=>checkClaimStrength('verify','依据记录，发生了什么？',parts,cards,callback)

test('a completed-action list is checked against the cited evidence even if its first clause correctly describes an intention',async()=>{
  const text='值班员准备封闭月台。接着封闭月台和乘客说明情况依次发生。'
  const issues=await run([segment(text,'plans','decision')],(stage,instructions,role,{paragraphs})=>{
    assert.deepEqual(paragraphs,[{i:0,type:'fact',text,checks:['event'],sources:[plans.text,decision.text]}])
    assert.equal(stage,'verify-strength')
    assert.equal(role,'verifier')
    return {rows:[{i:0,ok:false,claim:'封闭月台和乘客说明情况依次发生',why:'出处只记录准备封闭和乘客解释。'}]}
  })
  assert.match(issues[0],/准备封闭/)
})

test('an explicit implementation or regulation in a cited source can pass the targeted review',async()=>{
  const rows=[segment('值班员封闭了月台。','plans','completed'),segment('按规定，作废车票须交回柜台。','observation','regulation')]
  const issues=await run(rows,(_stage,_instructions,_role,{paragraphs})=>{
    assert.deepEqual(paragraphs.map(p=>p.checks),[['event'],['rule']])
    return {rows:[{i:0,ok:true,source:1,quote:'封闭了月台'},{i:1,ok:true,source:1,quote:'一切作废车票须交回柜台'}]}
  })
  assert.deepEqual(issues,[])
})

test('a particular choice does not authorize a customary rule, and another paragraph’s citation cannot prove it',async()=>{
  const rows=[segment('按常规应该交回旧票，她却保留了。','observation'),segment('现场另有张贴的规程。','regulation')]
  const issues=await run(rows,(_stage,_instructions,_role,{paragraphs})=>{
    assert.deepEqual(paragraphs.map(p=>p.sources),[[observation.text]])
    return {rows:[{i:0,ok:false,claim:'按常规应该交回旧票',why:'原文只证明这一次没有交回。'}]}
  })
  assert.match(issues[0],/这一次/)
  const wrongSource=await run(rows,()=>({rows:[{i:0,ok:true,source:0,quote:regulation.text}]}))
  assert.notDeepEqual(wrongSource,[])
})

test('plain preparations, individual choices and explicit limits do not start an unnecessary review',async()=>{
  const items=[segment('值班员准备封闭月台；后来改变了安排。','plans','decision'),
    segment('她选择留下旧票，这不能证明制度允许所有人保留。','observation')]
  assert.deepEqual(await run(items,()=>assert.fail('no upgraded claim')),[])
})

test('duplicate or absent review indexes are rejected even with real supporting quotes',async()=>{
  const items=[segment('值班员封闭月台后离开了。','plans','completed'),segment('按惯例要交回旧票。','observation')]
  for (const report of [null,{rows:[{i:0,ok:true,source:1,quote:'封闭了月台'}]},
    {rows:[{i:0,ok:true,source:1,quote:'封闭了月台'},{i:0,ok:true,source:1,quote:'封闭了月台'}]}]) {
    assert.notDeepEqual(await run(items,()=>report),[])
  }
})
