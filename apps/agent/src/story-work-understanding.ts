import { isRecord } from './record.ts'
import { createHash } from 'node:crypto'
import { demand, freezeSceneData, type SceneIntelligence, type SceneRequest } from './original-scene-domain.ts'
import { storyRuntimeReaderSnapshot } from './story-runtime-narrative.ts'

export function understandingDigest(value: unknown) {
  const json = JSON.stringify(value, (_key, item: unknown) => isRecord(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item)
  return createHash('sha256').update(json).digest('hex')
}
type Topic = 'psychology' | 'perspective' | 'relationship' | 'character_arc' | 'story_arc' | 'world_constraint' | 'unresolved' | 'contradiction'
type Kind = 'canonical_fact' | 'ai_interpretation' | 'hypothesis' | 'user_generated'
type Citation = { id:string; source:string; anchors:readonly string[] }
export type UnderstandingFinding = {
  id:string; topic:Topic; kind:Kind; characters:string[]; value:unknown; citations:Citation[]
  confidence:number | 'unassessed'; fingerprint:string
}
export type WorkUnderstandingProjection = {
  schemaVersion:1; workVersion:string; branchId:string; branchRevision:number; revision:number; snapshotId:string
  parentSnapshotId:string | null; findings:UnderstandingFinding[]
  changes:{id:string; before:string | null; after:string | null; kind?:'entered_scope'|'revised'|'left_scope'|'private_state_removed'}[]
}

export function readPriorUnderstanding(raw: unknown): WorkUnderstandingProjection {
  const validHash = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
  demand(isRecord(raw) && raw.schemaVersion === 1 && typeof raw.workVersion === 'string' && typeof raw.branchId === 'string'
    && Number.isSafeInteger(raw.branchRevision) && Number(raw.branchRevision) >= 0 && Number.isSafeInteger(raw.revision) && Number(raw.revision) >= 1
    && validHash(raw.snapshotId) && (raw.parentSnapshotId === null || validHash(raw.parentSnapshotId))
    && Array.isArray(raw.findings) && Array.isArray(raw.changes),'understanding','Invalid previous understanding envelope')
  const ids = new Set<string>()
  for (const row of raw.findings) {
    demand(isRecord(row) && typeof row.id === 'string' && !ids.has(row.id)
      && ['psychology','perspective','relationship','character_arc','story_arc','world_constraint','unresolved','contradiction'].includes(String(row.topic))
      && ['canonical_fact','ai_interpretation','hypothesis','user_generated'].includes(String(row.kind))
      && Array.isArray(row.characters) && row.characters.every(name=>typeof name==='string') && 'value' in row
      && (row.confidence === 'unassessed' || typeof row.confidence === 'number' && row.confidence >= 0 && row.confidence <= 1)
      && Array.isArray(row.citations) && row.citations.length && row.citations.every(ref=>isRecord(ref) && typeof ref.id === 'string'
        && typeof ref.source === 'string' && Array.isArray(ref.anchors) && ref.anchors.every(id=>typeof id==='string'))
      && validHash(row.fingerprint),'understanding','Invalid previous finding')
    const {fingerprint,...material} = row
    demand(understandingDigest(material) === fingerprint,'understanding','Previous finding fingerprint mismatch')
    ids.add(row.id)
  }
  demand(raw.changes.every(change=>isRecord(change) && typeof change.id === 'string' && (change.before===null || validHash(change.before))
    && (change.after===null || validHash(change.after))),'understanding','Invalid previous revision changes')
  return raw as WorkUnderstandingProjection
}

/** Re-derive a projection from published receipts and private branch state. A revision records changed item hashes.
 * Original assertion authority and all earlier snapshots stay with their respective stores. */
export function projectWorkUnderstanding(input: SceneRequest, context: SceneIntelligence, previous?: WorkUnderstandingProjection): WorkUnderstandingProjection {
  const inherited = !!previous && previous.branchId !== input.branchId
  if (previous) demand(previous.workVersion === context.workVersion
    && (inherited ? input.understandingAncestorId === previous.branchId : previous.branchRevision <= input.revision),
    'understanding','A revision requires the same work version and branch or its authorized ancestor, at an equal or later branch head')
  if (input.understandingAncestorId !== undefined) demand(inherited && previous?.branchId === input.understandingAncestorId,
    'understanding','Mismatched inherited branch snapshot')
  const visible = storyRuntimeReaderSnapshot(context.understanding)
  const receipts = new Map(visible.evidence.filter(e => context.sources.some(s => s.id === e.evidence_id)).map(e => [e.evidence_id,e]))
  const findings: UnderstandingFinding[] = []
  const branchSource = 'branch/'+input.branchId+'/revision/'+input.revision
  function add(topic: Topic, key:string, kind:Kind, characters:string[], value:unknown, evidenceIds:readonly string[], branchPath?:string) {
    const ids = [...new Set(evidenceIds)]
    if (ids.some(id => !receipts.has(id)) || !ids.length && !branchPath) return
    const evidence = ids.map(id => receipts.get(id)!)
    const citations = evidence.map((row): Citation => ({id:row.evidence_id,source:row.provenance!.source,anchors:row.provenance!.anchors}))
    if (branchPath) citations.push({id:branchSource,source:'private_branch',anchors:[branchPath]})
    const confidence = evidence.map(row => row.provenance!.confidence)
    const item = {id:topic+'/'+key,topic,kind,characters,value,citations,
      confidence:confidence.length && confidence.every((score): score is number => score !== null) ? Math.min(...confidence) : 'unassessed' as const}
    // Preserve the first observed branch revision for an unchanged private field.
    const prior = branchPath && !inherited && previous?.findings.find(row => row.id === item.id)
    if (prior && prior.kind === 'user_generated' && prior.topic === topic && prior.confidence === 'unassessed'
      && prior.citations.every(ref=>ref.source==='private_branch' && ref.id.startsWith('branch/'+input.branchId+'/revision/') && ref.anchors.includes(branchPath))
      && understandingDigest(prior.characters) === understandingDigest(characters)
      && understandingDigest(prior.value) === understandingDigest(value)) findings.push(prior)
    else findings.push({...item,fingerprint:understandingDigest(item)})
  }
  for (const asset of Object.values(context.assets)) for (const [trait,slot] of Object.entries(asset.traits)) {
    const topic = trait === 'characterArc' ? 'character_arc' : 'psychology'
    const path = JSON.stringify([asset.name,trait])
    for (const id of slot.evidenceIds) {
      const source = context.sources.find(row => row.id === id)!
      add(topic,path+'/'+id,source.kind === 'fact' ? 'canonical_fact' : 'ai_interpretation',[asset.name],{trait,text:source.text},[id])
    }
    if (slot.branchValue !== undefined) add(topic,path+'/branch','user_generated',[asset.name],{trait,text:slot.branchValue},[],path)
  }
  for (const row of visible.knowledge) {
    if (row.viewpoint.kind !== 'character') continue
    const evidenceIds = row.evidence.map(b => b.evidence_id)
    add('perspective',row.knowledge_id,'ai_interpretation',[row.viewpoint.character_id],{status:row.status,proposition:row.proposition},evidenceIds)
  }
  for (const row of context.relationships)
    add('relationship',JSON.stringify([row.from,row.to,...row.evidenceIds]),'ai_interpretation',[row.from,row.to],row,row.evidenceIds)
  for (const row of context.standpoints) for (const [field,value] of Object.entries(row.branchState)) {
    const key = JSON.stringify([row.from,row.to,field])
    add('relationship','branch/'+key,'user_generated',[row.from,row.to],{from:row.from,to:row.to,field,value},[],key)
  }
  for (const row of visible.narrative_meanings) {
    add('story_arc',row.meaning_id,'ai_interpretation',[],{role:row.role,claim:row.claim,interpretationIds:row.interpretation_ids},row.evidence.map(b=>b.evidence_id))
  }
  for (const row of context.rules) add('world_constraint',row.id,'canonical_fact',[],{type:row.category,text:row.text},[row.id])
  for (const [key,value] of Object.entries(context.branch.world))
    add('world_constraint','branch/'+key,'user_generated',[],{key,value},[],JSON.stringify(['world',key]))
  for (const question of context.branch.unresolvedQuestions)
    add('unresolved',understandingDigest(question),'user_generated',[],{question},[],'unresolvedQuestions')
  for (const row of visible.interpretations) {
    if (row.evidence.some(b=>b.evidence_type === 'contradicted'))
      add('contradiction',row.interpretation_id,'ai_interpretation',[],row.claim,row.evidence.map(b=>b.evidence_id))
  }
  const byPerspective = new Map<string, typeof visible.knowledge>()
  for (const row of visible.knowledge) {
    if (row.viewpoint.kind !== 'character') continue
    const key = JSON.stringify([row.viewpoint.character_id,row.proposition])
    byPerspective.set(key,[...byPerspective.get(key) ?? [],row])
  }
  for (const [key,entries] of byPerspective) {
    if (!entries.some(row=>row.status==='knows') || !entries.some(row=>row.status==='unaware')) continue
    const actor = entries[0].viewpoint
    if (actor.kind === 'character') add('contradiction',understandingDigest(key),'ai_interpretation',[actor.character_id],
      {issue:'incompatible_knowledge',knowledgeIds:entries.map(row=>row.knowledge_id)},entries.flatMap(row=>row.evidence.map(b=>b.evidence_id)))
  }
  findings.sort((a,b)=>a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const snapshotId = understandingDigest([context.workVersion,input.branchId,input.revision,context.understanding,context.branch,Object.keys(context.assets).sort(),findings.map(row=>row.fingerprint)])
  if (previous?.snapshotId === snapshotId) return previous
  const before = new Map(previous?.findings.map(row=>[row.id,row.fingerprint]))
  const after = new Map(findings.map(row=>[row.id,row.fingerprint]))
  const changes: WorkUnderstandingProjection['changes'] = []
  for (const id of [...new Set([...before.keys(),...after.keys()])].sort()) {
    if (before.get(id) === after.get(id)) continue
    const privateField = previous?.findings.find(row=>row.id===id)?.kind === 'user_generated'
    changes.push({id,before:before.get(id) ?? null,after:after.get(id) ?? null,kind:!before.has(id) ? 'entered_scope'
      : after.has(id) ? 'revised' : privateField ? 'private_state_removed' : 'left_scope'})
  }
  return freezeSceneData({schemaVersion:1,workVersion:context.workVersion,branchId:input.branchId,branchRevision:input.revision,
    revision:(previous?.revision ?? 0)+1,snapshotId,parentSnapshotId:previous?.snapshotId ?? null,findings,changes})
}
