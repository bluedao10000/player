import assert from 'node:assert/strict'
import { buildRuntimeUnderstanding, collectRuntimeEvidence } from '../../src/story-runtime-evidence.ts'

const baseCard = {kind:'assertion',title:'Harbor',href:'/work/harbor',source:'Harbor chapter 1',assertionType:'fact'}
const card = (id,domain,predicate,text,more={}) => ({...baseCard,id:'harbor/1/assertion/'+id,domain,predicate,text,
  evidenceIds:['harbor/1/chapter/a'],...more})
const rule = card('bell','world','harbor.rule','The fog bell rings at six.')
const signal = card('lamp','character','state.knows','Mara knows the lamp code.',{subject:'Mara',perspective:'Mara',knowledgeScope:'character'})
const privateCode = card('map','character','state.knows','Ivo knows the hidden berth.',{subject:'Ivo',perspective:'Ivo',knowledgeScope:'character'})
const desire = card('home','character','character.desire','Mara wants shelter for the boats.',{subject:'Mara'})
const cards = [rule,signal,privateCode,desire]
const understanding = await buildRuntimeUnderstanding(collectRuntimeEvidence(cards,{work:'harbor',primaryCardIds:[rule.id]}),'Continue at the harbor.',undefined,2)
const empty = {characters:{Mara:{location:'pier'},Ivo:{}},world:{},relationships:{Mara:{Ivo:{trust:'low'}},Ivo:{Mara:{trust:'high'}}},
  memories:{watch:{id:'watch',scope:'character',subject:'Ivo',quote:'An unlit tower.',text:'An unlit tower.'}},unresolvedQuestions:[],lastScene:''}
const input = {turnId:'turn1',work:'harbor',version:1,branchId:'private-branch',revision:0,question:'Continue the scene at the harbor.',state:empty,cards,understanding}
const plan = {goal:'Get the boats home',setting:'Pier at dusk',conflict:'Tide rises while the bell is silent',situation:{established:['The boats are already at the pier.'],pending:['The shutter is closed.'],risk:'The tide may leave the boats stranded.'},
  cast:[{name:'Mara',origin:'known',initialState:'Waiting on the pier',goal:'Guide the boats',options:['Ring the fog bell','Light the lamp'],knownEvidenceIds:[signal.id]},
        {name:'Ivo',origin:'known',initialState:'On watch',goal:'Stay hidden',options:['Raise the shutter','Stay below'],knownEvidenceIds:[]}],
  beats:[{actor:'Mara',event:'Mara lights the lamp',emotionBefore:'worried',emotionAfter:'resolved'},
    {actor:'Ivo',event:'Ivo raises the shutter',emotionBefore:'wary',emotionAfter:'relieved'}],
  stateChanges:[{subject:'Mara',key:'location',before:'pier',after:'tower'}],
  relationshipChanges:[{from:'Mara',to:'Ivo',key:'trust',before:'low',after:'growing'}],evidenceReferences:[rule.id],unresolvedQuestions:[]}
const first = 'At the tower door, Mara lit the lamp.'
const second = 'Ivo raised the shutter with both hands.'
const draft = {scene:first+'\n\n'+second,events:[{text:first,memoryQuote:first},{text:second,memoryQuote:second}]}
function fixture(overrides = {}) {
  const log = []
  const phase = async (stage,instructions,role,payload) => {
    log.push({stage,role,payload})
    if (Object.hasOwn(overrides,stage)) return overrides[stage](payload)
    stage = stage.slice(stage.indexOf('original-')).replace(/-repair$/,'').replace(/-revision$/,'')
    if (Object.hasOwn(overrides,stage)) return overrides[stage](payload)
    if (stage === 'original-plan') return structuredClone(plan)
    if (stage.startsWith('original-decision-')) {
      const actor = payload.actor
      return {ranked:actor.options.map((option,i) => ({option,possible:actor.name === 'Ivo' || i > 0,motive:'Keep the boats safe',cost:'Leaves the pier'})),
        steps:payload.beats.map(beat=>({beat:beat.index,cue:'A light appeared',option:actor.options[actor.name==='Ivo' ? 0 : 1],action:beat.event,reason:'To guide the boats'})),emotion:'Resolved',dialogue:'Hold the light.',knowledgeUsed:actor.knownEvidenceIds,
        knowledgeBasis:actor.knownEvidenceIds.map(id=>({id,beat:payload.beats[0].index,quote:payload.sources.find(s=>s.id===id).text,reasonFragment:'To guide the boats'}))}
    }
    if (stage === 'original-compose') return structuredClone(draft)
    if (role === 'verifier') return {checks:Object.fromEntries(payload.criteria.map(c => [c,true])),issues:[]}
    assert.fail(stage)
  }
  return {phase,log}
}

export {card, cards, desire, draft, first, fixture, input, plan, privateCode, rule, second, signal}
