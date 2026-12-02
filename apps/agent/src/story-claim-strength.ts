import type { Assertion, Segment } from './story-intelligence.ts'

type Phase = (stage: string, instructions: string, role: 'renderer' | 'verifier', payload: unknown) => Promise<unknown>

const instructions = [
  '核对指定段落中的两种说法。只读 question、每段实际给读者的 text 和该段自己的 sources。不要回答原问，也不要评文风。',
  'event：逐次核对同一动作是否只被计划、准备、尝试、担心，还是原文已写明实际发生。注意同一段先说准备、后面又将它列入已经发生的动作序列。一次出现“准备”不会抹去另一处明确写出的实施。用其他事件替代所问动作，或看到有人解释，就推断该动作完成，均缺少证据。',
  'rule：区分人物在这次情形的做法、人物自己的命令、适用于所有类似情况的规章或惯例。一个容器、选项或未采取的动作不足以证明常规要求。若正文只描述本次行动、明确局限或引用确实写出的规则，应当通过。解读和有条件假设亦可通过，但不能借这种标签预设一项未明示的普遍制度。',
  '仅输出 JSON {"rows":[{"i":0,"ok":true,"source":1,"quote":"逐字短引文"}]}。每个输入段落 i 只列一次。通过时从该段的任一实际来源选能区分行动与准备、个例与规则的最短连续原话；限定材料所能证明的边界时，可引那项实际观察。该来源的编号是该段 sources 数组下标。若有过度断言，用 {"i":0,"ok":false,"claim":"从本段逐字摘出的过度断言","why":"原文实际写到了哪一步，应删去或限定什么"}。不要改写证据。',
].join('\n')

// These markers select clauses for a second reading; they never decide whether
// a particular action was carried out or whether the work establishes a rule.
const sourceIntention = /(?:准备(?:去)?|打算(?:去)?|计划(?:要)?|正要|试图|尝试)([\p{Script=Han}]{2})|\b(?:prepar(?:es?|ed|ing)|plans?|planned|attempt(?:s|ed)?|about) to ([a-z]{3,})/giu
const qualifiedAction = /(?:准备|打算|计划|正要|想要|要|可能|试图|尝试|担心|害怕|尚未|并未|没有|能否|是否)(?:去)?$|\b(?:to|might|could|would|never|not)\s*$/iu
const eventList = /(?:依次|先后)(?:发生|展开|进行|出现|呈现)|\b(?:sequence of events|occurred in order)\b/iu
const policyClaim = /(?:按(?:照)?|依(?:照)?|根据|遵循|打破|违背|照)(?:一般的?|通常的?)?(?:常规|惯例|规定|规程|规矩|制度|规则)|(?:通常|一般|一律)(?:都)?(?:应当|应该|必须|不得|禁止)|(?:制度|规章|规定)(?:上)?(?:要求|规定|禁止|允许)|\b(?:under (?:the |normal |standard )?(?:rules?|policy|procedure)|normally (?:must|should|requires?)|is required by (?:policy|law))\b/giu
const boundary = /(?:不能|无法|不足以|未能|并未|没有|未)(?:据此|由此)?(?:推出|证明|说明|确定|断定|确认|显示|提到|写明)?[^，。！？；]{0,8}$|\b(?:cannot|does not|no (?:proof|evidence))[^,.!?;]{0,25}$/iu

function risks(text: string, sources: string[]) {
  const result: string[] = []
  const mentioned = sources.flatMap(source=>Array.from(source.matchAll(sourceIntention),match=>match[1] ?? match[2].toLowerCase()))
  const normalized = text.toLowerCase()
  if (mentioned.length && (eventList.test(text) || mentioned.some(term=>{
    let at = normalized.indexOf(term)
    while (at>=0) {
      if (!qualifiedAction.test(normalized.slice(Math.max(0,at-30),at))) return true
      at = normalized.indexOf(term,at+term.length)
    }
    return false
  }))) result.push('event')
  if (Array.from(text.matchAll(policyClaim)).some(hit=>!boundary.test(text.slice(0,hit.index)))) result.push('rule')
  return result
}

export async function checkClaimStrength(stage: string, question: string, segments: Segment[], cards: ReadonlyMap<string,Assertion>, phase: Phase): Promise<string[]> {
  const paragraphs = segments.flatMap((item,i)=>{
    const sources = item.cardIds.map(id=>cards.get(id)?.text ?? '')
    const checks = risks(item.text,sources)
    return checks.length ? [{i,type:item.type,text:item.text,checks,sources}] : []
  })
  if (!paragraphs.length) return []
  const report = await phase(stage+'-strength',instructions,'verifier',{question,paragraphs})
  const incomplete = ['请逐段对照各自来源，保留已证实的行为状态与规则范围。']
  if (!report || typeof report!=='object' || !('rows' in report) || !Array.isArray(report.rows) ||
      report.rows.length!==paragraphs.length) return incomplete
  const seen = new Set<number>()
  const issues: string[] = []
  for (const row of report.rows) {
    const item = paragraphs.find(p=>p.i===row?.i)
    if (!item || seen.has(item.i)) return incomplete
    seen.add(item.i)
    if (row.ok===true && Number.isInteger(row.source) && typeof row.quote==='string' &&
        row.quote.trim() && item.sources[row.source]?.includes(row.quote.trim())) continue
    if (row.ok!==false || typeof row.claim!=='string' || !row.claim.trim() || !item.text.includes(row.claim.trim()) ||
        typeof row.why!=='string' || !row.why.trim()) return incomplete
    issues.push(`第 ${item.i+1} 段的“${[...row.claim.trim()].slice(0,75).join('')}”：${[...row.why.trim()].slice(0,160).join('')}`)
  }
  return issues
}
