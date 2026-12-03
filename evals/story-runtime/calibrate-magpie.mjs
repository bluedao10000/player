// These invented passages are the only evidence sent to the named reviewer route.
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openUsage} from '../../apps/agent/src/model-api.ts'
import { createModels } from '@earendil-works/pi-ai/models'
import { contentConfig } from '../../apps/agent/src/content-config.ts'
import { contentProvider } from '../../apps/agent/src/content-provider.ts'
import { collectRuntimeEvidence,buildRuntimeUnderstanding } from '../../apps/agent/src/story-runtime-evidence.ts'
import { reviewStoryTracks } from '../../apps/agent/src/story-runtime-review.ts'
import { withStoryRuntimeWire } from '../../apps/agent/src/story-runtime-wire.ts'

const modelId='volcengine/deepseek-v4.1-flash'
const config=contentConfig()
assert.equal(config.connection,'magpie')
assert.equal(config.reviewModel,modelId)
const card={id:'probe/1/scene/evidence/gate',kind:'evidence',title:'舱门',source:'原创校准短篇',href:'/probe',
  text:'舱门外的水已没过第二级台阶。米拉双手抵着门，只有她够得着门闩。唯一的钥匙在罗安手里。他把钥匙递到米拉手心，好让她锁住舱门。米拉扣上了门闩，水被挡在外面。',assertionType:'fact',domain:'passage',predicate:'observation'}
card.evidenceIds=[card.id]
const base='水没过了第二级台阶。钥匙在罗安手里，能碰到门闩的却是抵着门的米拉。罗安把钥匙递过去，米拉终于扣上了门闩。水留在门外。'
const samples=[
  ['control',base,[true,true,true]],
  ['fact-only',base.replace('第二级','第五级'),[false,true,true]],
  ['story-only',base.replace('水留在门外。','水留在门外。水留在门外。水留在门外。'),[true,false,false]]
]
const question='把两人在舱门口的困境和选择讲给第一次听的人。'
const snapshot=await buildRuntimeUnderstanding(collectRuntimeEvidence([card],{work:'probe',primaryCardIds:[card.id]}),question)
openUsage(mkdtempSync(join(tmpdir(),'folio-synthetic-calibration-')))
const models=createModels()
const provider=contentProvider('synthetic-review-calibration','review','calibration')
models.setProvider(provider)
const model=provider.getModels().find(m=>m.id===modelId)
const results=[]
for(const [name,text,expected] of samples){
  const calls=[]
  const request=async(stage,instructions,role,payload)=>{
    const answer=await models.completeSimple(model,{systemPrompt:instructions,
      messages:[{role:'user',content:JSON.stringify(payload),timestamp:Date.now()}]}, {maxTokens:1200,signal:AbortSignal.timeout(120000)})
    if(answer.stopReason==='error') throw Error(answer.errorMessage?.slice(0,240) || 'gateway returned an error')
    calls.push({stage,model:answer.model,reason:answer.stopReason,usage:answer.usage.totalTokens,response:answer.responseId})
    const raw=answer.content.filter(b=>b.type==='text').map(b=>b.text).join('')
    let parsed
    try{parsed=JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/gi,''))}catch{}
    return {raw,parsed}
  }
  const phase=withStoryRuntimeWire(async(...args)=>(await request(...args)).parsed,request)
  const verdict=await reviewStoryTracks('synthetic',question,'storytelling',snapshot,[],[{type:'fact',text,cardIds:[card.id]}],phase)
  results.push({name,expected,observed:[verdict.fact.pass,...verdict.story.votes],verdict,calls})
}
console.log(JSON.stringify({route:modelId,results},null,2))
