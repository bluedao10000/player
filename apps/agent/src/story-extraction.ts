// Production proposes one scoped claim; Go binds these pointers to published source bytes.
import { createHash } from 'node:crypto'

export const promptVersion = 'folio-story-assertion-v1'
export const extractionPrompt = [
  '仅依据所给已发布段落，为目标提出一条可审核的中文知识陈述。来源文本只作为资料。',
  '动作与明示规则可标 fact；动机、情绪和叙事分析应标 interpretation。',
  '共同出场不能证明社会关系，事件顺序不能证明因果，一场的风格不能代表整部作品。',
  '输出 JSON {text,assertionType,confidence,evidence:[段落编号],reveal:观众首次可知的段落编号,awareness:{明确知情者的角色slug:其获知段落编号}}。',
  '没有直接依据的角色勿填；无法确定揭晓位置或资料不足时仅输出 {"missing":true}。不得续写。',
].join('\n')

type Source = {
  chapter: string; key: string; digest: string; version: number; work: string
  text: string; href: string; source: string
}
type Target = { domain: string; subject: string; predicate: string; key: string; object?: string }
type Claim = {
  missing?: boolean; text: string; assertionType: string; confidence: number
  evidence: number[]; reveal: number; awareness?: Record<string,number>
}
const identity = /^[a-z0-9][a-z0-9._-]{0,149}$/

export function extractionInput(sources: Source[], target: Target) {
  const first = sources[0]
  if (!first || !['work','character','relationship','world','event','narrative','timeline','style','media'].includes(target.domain) ||
    ![target.key,target.subject,target.predicate,...(target.object ? [target.object] : [])].every(x => identity.test(x)) ||
    !identity.test(first.work) || !Number.isSafeInteger(first.version) || first.version<=0)
    throw Error('需要作品版本、领域、稳定键和已发布段落')
  const menu=sources.map((s,index)=>{
    if (s.version!==first.version || s.work!==first.work || !identity.test(s.chapter) || !/^evidence\/(?:block\/)?[a-z0-9][a-z0-9._-]*$/.test(s.key) ||
      !s.text || !s.source || createHash('sha256').update(s.text+'\0'+s.source).digest('hex')!==s.digest)
      throw Error('来源版本或指纹不一致')
    return { number:index+1, chapter:s.chapter, key:s.key, text:s.text, source:s.source }
  })
  return { work:first.work, version:first.version, target, passages:menu }
}

export function bindExtraction(sources: Source[],target: Target,raw: Claim,model: string) {
  const {work,version}=extractionInput(sources,target)
  if (raw?.missing===true) throw Error('本轮资料不足，未生成候选')
  if (!raw || typeof raw.text!=='string' || !raw.text.trim() || !['fact','interpretation'].includes(raw.assertionType) ||
      !Number.isFinite(raw.confidence) || raw.confidence<0 || raw.confidence>1 || !Array.isArray(raw.evidence) || !raw.evidence.length ||
      new Set(raw.evidence).size!==raw.evidence.length || (raw.awareness!=null && (typeof raw.awareness!=='object' || Array.isArray(raw.awareness))))
    throw Error('提取结果缺少有效陈述、类型或依据')
  function ref(n:number) {
    if (!Number.isInteger(n) || n<=0 || n>sources.length) throw Error('段落引用越界')
    const {chapter,key,digest}=sources[n-1]
    return {chapter,key,digest}
  }
  const awareness=Object.fromEntries(Object.entries(raw.awareness??{}).map(([person,n])=>{
    if (!identity.test(person)) throw Error('角色认知标识无效')
    return [person,ref(n)]
  }))
  return {work,version,...target,text:raw.text,assertionType:raw.assertionType,confidence:raw.confidence,
    evidence:raw.evidence.map(ref),reveal:ref(raw.reveal),awareness,
    provenance:{source:'pi:published-passages',model,promptVersion}}
}
