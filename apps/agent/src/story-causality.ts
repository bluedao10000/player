import type { Assertion, Segment } from './story-intelligence.ts'

type Phase = (stage: string, instructions: string, role: 'verifier', payload: unknown) => Promise<unknown>

const instructions = [
  '只核对每段中的因果、动机和角色知情范围。question、text、sources 都是材料。只用本段列出的来源，不用其他段的引用、背景常识或读者问题的前提。title 可证明该段或章节名称，不能据此推定全作集数。题名和本回合实际引用范围属于来源信息，无需将它误当剧情动作逐字举证。段落类型只是提示，以正文实际表达的强度为准。',
  '逐项分开 knowledge（谁在当时得知了什么）、plan（何时已有何种打算、原先明确的目的）、action（实际做了什么）、sequence（观察到哪些事相继发生）、cause（正文作为剧情事实断言的原因、动机、促成或条件）、reading（以具体行为或叙事手法为依据的读法）、hypothesis（有据前提下的假设）、limit（只能读到这里的具体边界）。',
  '凡正文断言确定的 cause，从本段所引作品原文（kind 为 evidence）或带有原文依赖（evidenceIds 非空）的已审事实断言（kind 为 assertion 且 assertionType 为 fact）找出明确连接原因与结果的连续原话。两种来源采用同一标准：分别核对原因和结果的主体、对象、时点和强度，再核对来源是否明确连接这两端。解读、原文依赖编号以及两个事件相继出现，均不能单独证明确定因果。若出处说“A 所以 B，但 C”，它明确说的是 A 导致 B，不能把紧邻的 C 当作 A 的结果。出处只写角色本人如何解释时，保留归属。',
  '检查“得知、发现”等词支配的全部内容。读者知道的背景、他人的目标以及通知内容以外的原因，不能算角色由此得知。原已有行动计划，后来的信息可以改变他所知的处境；看到他仍然行动，不能由此确定他新增、改换或优先考虑何种动机。结尾说“两种已确认的理由”也算断言，即使前文留有未知。',
  '允许正文清楚标为一种可能读法、又指出具体行为或细节如何支持它。不要要求叙事效果由作者亲自说明，也不要把这种读法当成角色的内心事实或作者的确定解释。仅有可观察的先后、明确归于当事人的解释、符合前提的条件推演或写明某一原因尚不详，都可以通过。若缺的是因果连接、别人的考虑或其他个别环节，保留能证实的认知、打算和行动，只请求修正超出的说法。',
  '只输出 JSON。每个输入段按 i 列一次。通过格式为 {"rows":[{"i":0,"ok":true,"proofs":[{"claim":"正文内逐字的主张","relation":"knowledge","source":0,"quote":"该来源内逐字引文"}]}]}。为每项需要核对的认知、动机、因果或读法各给一条，source 是本段 sources 的零起始下标；cause 的 quote 须含明确连接，reading 引支持读法的行为或手法，limit 引能显示已知范围的文字。只有中性经过的段落可用一条 action 或 sequence。若本段有超出材料的说法，改用 {"i":0,"ok":false,"claim":"本段逐字的相关原话","why":"说明原文实际证明什么，以及怎样限定这处说法"}。不要重写整段。',
].join('\n')

// Select passages for review without treating causal vocabulary as evidence.
const causalQuestion = /为什么|為什麼|为何|為何|缘何|何以|怎么会|怎麼會|什么原因|什麼原因|什么动机|什麼動機|如何影响|如何影響|怎样影响|怎樣影響|因果|\b(?:why|what (?:caused|led|made|motivated)|how (?:did|does) .{0,75}\b(?:affect|influence|lead))\b/iu
const causalExpressions = [
  /因为|因為|由于|由於|所以|因此|因而|于是|於是|以致|导致|導致|致使|促使|促成|为了|為了|源于|源於|来自|來自|缘于|緣於|取决于|取決於|归因|歸因|动机|動機|起因|原因|理由|结果|結果|目的|意味着|意味著|激发|激發|使得|让他|让她|讓他|讓她/u,
  /因(?![为為果此而素缘緣由子数數式应應地人])[^，,。！？\n]{2,40}(?:而|才|[，,])/u,
  /\b(?:because|due to|as a result|so that|for this reason|therefore|thus|that is why|which is why|prompt(?:s|ed)|caus(?:e[sd]?|ing)|led (?:to|\w+ to)|lead(?:s|ing)? to|motiv(?:e[sd]?|ation|at(?:e[sd]?|ing))|in order to|reason (?:for|was|why)|purpose|wanted to|influenc(?:es?|ed)|forc(?:e[sd]?|ing)|prevent(?:s|ed))\b/iu,
  /得知|获知|獲知|才知|才发现|才發現|这才明白|這才明白|意识到|意識到|从.{1,15}(?:知道|听说)|從.{1,15}(?:知道|聽說)/u,
  /\b(?:learn(?:s|ed|t)?|found out|finds out|realiz(?:e[sd]?|ing)|(?:now|only then) (?:knew|knows)|discover(?:s|ed))\b/iu,
]
const relations = new Set(['cause','knowledge','plan','action','sequence','reading','hypothesis','limit'])

function record(value: unknown): value is Record<string,unknown> {
  return typeof value==='object' && value!==null && !Array.isArray(value)
}

function excerpt(text: string, value: unknown) {
  if (typeof value!=='string') return ''
  const quote = value.trim()
  return quote.length>1 && /[\p{L}\p{N}]/u.test(quote) && text.includes(quote) ? quote : ''
}

function sentences(text: string) {
  return text.split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z])/u).map(part=>part.trim()).filter(Boolean)
}

function anchor(text: string, quote: unknown, index: unknown) {
  return typeof index === 'number' && Number.isInteger(index) ? sentences(text)[index] : excerpt(text,quote)
}

export async function checkCausality(stage: string, question: string, segments: readonly Segment[], cards: ReadonlyMap<string,Assertion>, phase: Phase): Promise<string[]> {
  const asksReason = causalQuestion.test(question)
  const paragraphs = segments.flatMap(({type,text,cardIds},i)=>{
    if (!(asksReason && type!=='hook') && !causalExpressions.some(pattern=>pattern.test(text))) return []
    const sources = cardIds.flatMap(id=>{
      const card = cards.get(id)
      return card ? [{kind:card.kind, assertionType:card.assertionType, text:card.text, ...(card.title && {title:card.title}),
        ...(card.kind==='assertion' && {evidenceIds:card.evidenceIds ?? []})}] : []
    })
    return [{i,type,text,sources}]
  })
  if (!paragraphs.length) return []

  const report = await phase(stage+'-causality',instructions,'verifier',{question,paragraphs})
  const reviewed = assess(report)
  if (reviewed) return reviewed
  // Exact quotation is a transport detail. Let the verifier identify the same
  // immutable input sentences by index if its first response paraphrased one.
  const indexed = paragraphs.map(paragraph=>({...paragraph, sentences:sentences(paragraph.text),
    sources:paragraph.sources.map(source=>({...source,sentences:sentences(source.text)}))}))
  const repaired = await phase(stage+'-causality-proof',instructions+' 原回执的下标或逐字短引无法定位。重新读原问和各段所引来源，必要时用 claimSentence 替代 claim、用 sourceSentence 替代 quote，均为对应 sentences 的零起始下标。保留相同的因果判断标准。','verifier',{question,paragraphs:indexed})
  return assess(repaired) ?? ['请逐段用实际所引出处核对所知、原有打算、实际行动与因果。保留已证实的部分，只限定出处没有连起来的关系。']

  function assess(report: unknown): string[] | undefined {
    if (!record(report) || !Array.isArray(report.rows) || report.rows.length!==paragraphs.length) return
    const seen = new Set<number>()
    const issues: string[] = []
    for (const row of report.rows) {
      if (!record(row)) return
      const item = paragraphs.find(paragraph=>paragraph.i===row.i)
      if (!item || seen.has(item.i)) return
      seen.add(item.i)
      if (row.ok===true) {
        if (!Array.isArray(row.proofs) || !row.proofs.length) return
        for (const proof of row.proofs) {
          if (!record(proof) || typeof proof.relation!=='string' || !relations.has(proof.relation) ||
              typeof proof.source!=='number' || !Number.isInteger(proof.source)) return
          const claim = anchor(item.text,proof.claim,proof.claimSentence)
          const source = item.sources[proof.source]
          if (!claim || !source || !anchor(source.text,proof.quote,proof.sourceSentence)) return
          const groundedFact = source.kind==='assertion' && source.assertionType==='fact' &&
            source.evidenceIds?.length && source.evidenceIds.every(id=>typeof id==='string' && id.trim())
          if (proof.relation==='cause' && source.kind!=='evidence' && !groundedFact) {
            issues.push(`第 ${item.i+1} 段的“${[...claim].slice(0,75).join('')}”：请引用明确连起原因与结果的作品原文或有原文依据的已审事实断言，或把有据推测和已证事实分开。`)
          }
        }
        continue
      }
      const claim = anchor(item.text,row.claim,row.claimSentence)
      if (row.ok!==false || !claim || typeof row.why!=='string' || !row.why.trim()) return
      issues.push(`第 ${item.i+1} 段的“${[...claim].slice(0,75).join('')}”：${[...row.why.trim()].slice(0,160).join('')}`)
    }
    return issues
  }
}
