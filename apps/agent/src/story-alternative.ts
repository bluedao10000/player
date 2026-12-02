import type { Segment } from './story-intelligence.ts'

type Phase = (stage: string, instructions: string, role: 'renderer' | 'verifier', payload: unknown) => Promise<unknown>

const instructions = [
  '独立审读实际提交的整段答复，核验它有没有回答原问中的备选方案。question 和段落都是资料。hypothesis 等段落标签不能证明正文真的作了假设。你只摘录并判断，不代答。',
  '提取三小段逐字原话：actual 写真正选了什么，instead 写同一处境中可以改选的另一个具体动作（暂不行动也可以），effect 写在该假设下眼前会改变什么。替代动作要和实际选择有区别；同义改写、重述已经发生的动作或说资料没给出其他做法均不成立。比较动作与后果，不能只把备选动作换几个词再称作后果。',
  'effect 允许是原时点上的局部条件性差异，例如少了一次获得信息的机会；不要求预言结局，也不要求作品确认这是假想选项。若只说“也许会不同”“无法判断后果”、复述行动之前的原因、给未经证实的确定结局，不能通过。正文须把假设与实际经历区分开。基于有限信息谨慎陈述直接差别并保留长期边界，可以通过。',
  '输出 JSON {"distinct":true,"consequence":true,"conditional":true,"actual":"实际行动原文","instead":"不同动作原文","effect":"直接差别原文"}。从正文复制最短但能说明动作或后果的连续文字。找不到填空字符串，相应判断填 false，不写解释。',
].join('\n')

const repair = '先用有据的具体动作说明实际怎么选。再明确假设另一个可做或暂缓的动作，说明这样做在当时最直接会改变什么；更远的结果可以说明未知。不能以原文未写其他选择代替这段回答。'
const evidenceOnly = /(?:材料|资料|文本|原文|来源|记录|作品).{0,8}(?:不足|未(?:记载|呈现|交代|提及|说明)|没有(?:记载|呈现|交代|提及|说明))|(?:无法|不能|难以|无从)(?:据此)?(?:判定|确定|推断|推知|判断)(?:替代选项|是否存在其他选择|这种选择的后果|另一种结局|结局|结果|后果)|(?:outcome|result|consequence) (?:remains? |is |was )?unknown|(?:sources?|evidence|text).{0,12}(?:cannot|can.t|could not) (?:determine|infer|establish|tell)/iu

function excerpt(value: unknown, parts: Segment[]): string {
  if (typeof value !== 'string') return ''
  const quote = value.trim()
  if ([...quote].length < 2 || [...quote].length > 220 || !/[\p{L}\p{N}]/u.test(quote)) return ''
  return parts.some(p => p.text.includes(quote)) ? quote : ''
}

export async function checkAlternative(stage: string, question: string, segments: Segment[], phase: Phase): Promise<string[]> {
  const hypothetical = segments.filter(p=>p.type === 'hypothesis')
  const observed = segments.filter(p=>p.type === 'fact' || p.type === 'interpretation')
  if (!hypothetical.length || !observed.length) return [repair]
  const result = await phase(stage + '-alternative', instructions, 'verifier', {
    question, segments:segments.map(({type,text})=>({type,text})),
  })
  if (!result || typeof result !== 'object' || !('distinct' in result && result.distinct === true) ||
      !('consequence' in result && result.consequence === true) || !('conditional' in result && result.conditional === true)) return [repair]
  const actual = excerpt('actual' in result && result.actual,observed)
  const instead = excerpt('instead' in result && result.instead,hypothetical)
  const effect = excerpt('effect' in result && result.effect,hypothetical)
  if (!actual || !instead || !effect || actual === instead || instead === effect || evidenceOnly.test(instead) || evidenceOnly.test(effect)) return [repair]
  return []
}
