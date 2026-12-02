import test from 'node:test'
import assert from 'node:assert/strict'
import {checkAlternative} from '../src/story-alternative.ts'

const question = '她为什么当面交信，还能怎么选？'
const parts = [
  {type:'fact',text:'她决定当面交信，店长拆开后读到了消息。',cardIds:['a']},
  {type:'hypothesis',text:'如果她把信留在邮筒，店长在见她时就少了当面读到消息的机会。之后店长会怎样做无法判断。',cardIds:['a']},
]
const proof = {distinct:true,consequence:true,conditional:true,actual:'当面交信',instead:'把信留在邮筒',effect:'少了当面读到消息的机会'}

test('counterfactual verification binds the three excerpts to the full actual and hypothetical text',async()=>{
  const calls=[]
  const issues = await checkAlternative('recheck',question,parts,async(stage,instructions,role,payload)=>{
    calls.push([stage,role])
    assert.equal(payload.question,question)
    assert.deepEqual(payload.segments,parts.map(({type,text})=>({type,text})))
    return proof
  })
  assert.deepEqual(calls,[['recheck-alternative','verifier']])
  assert.deepEqual(issues,[])
})

test('a tag, a second account of the actual action, or a missing long-term outcome are insufficient',async()=>{
  for (const [body, verdict] of [
    ['她决定当面交信，但资料没有说明其他选项。',{...proof,instead:'当面交信',effect:'资料没有说明其他选项'}],
    ['如果当面交信，店长会读到消息。',{...proof,instead:'当面交信',effect:'店长会读到消息'}],
    ['如果把信留在邮筒，无法据此判断后果。',{...proof,effect:'无法据此判断后果'}],
    [parts[1].text,{...proof,effect:'店长永远没收到信'}],
    [parts[1].text,{...proof,distinct:false}],
    [parts[1].text,{...proof,conditional:false}],
  ]) {
    const issues = await checkAlternative('verify',question,[parts[0],{...parts[1],text:body}],async()=>verdict)
    assert.ok(issues.length)
  }
  assert.ok((await checkAlternative('verify',question,[parts[0]],async()=>{throw new Error('no hypothesis')})).length)
})
