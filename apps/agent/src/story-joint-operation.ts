// Same-scene travel gives no evidence about which people controlled a vehicle.
// This check covers only explicit two-person assignments in narrative text.
const uncertain = /(?:没有(?:依据|证据)(?:证明|显示|表明)?|未(?:知|证实|显示|说明|交代)|不能(?:证明|认定|确认)|无法(?:确定|判断)|是否|假如|如果|假设|另一种可能是|若是|即使|whether|no evidence|does not (?:show|establish)|unclear if|if)\s*$/iu
const plural = /(?:两人|二人|他们|她们|两名搭档|the pair|the two|they)\s*$/iu
const operation = /(?:一起|共同|一同|合力|都|曾|正|仍|则|趁乱|随后|又|便|还|\s+(?:jointly|both|together|had|then|were|would|once)\b|\s)*(?:驾驶(?!员|室|资格|技术)|驾船|驾车|驾艇|驾机|驾着|驾(?=[\p{Script=Han}]{1,10}号)|操纵(?:飞船|车辆|飞机|船只|汽车|快艇)|掌舵|开(?:车|船|飞机|飞船)|\b(?:drive|drove|driving|steer(?:ed|ing)?|pilot(?:ed|ing)?)\b(?=\s+(?:(?:the|a|an|their|our|that|his|her)\s+)?(?:[a-z-]+\s+){0,2}(?:car|truck|bus|vehicle|boat|ship|aircraft|plane|vessel|shuttle|spaceship|ferry|train|yacht)s?\b|\s+(?:away|off|home|back)\b))/giu
const joint = /^(?:\s*(?:和|与|跟|、|and|&)\s*)$/iu
const edge = /[，,。.!！？?；;：:\n]/u

function assignments(text: string, names: readonly string[]) {
  const mentions: Array<{name:string;start:number;end:number}> = []
  for (const name of names) {
    if (!name) continue
    for (let start = text.indexOf(name); start >= 0; start = text.indexOf(name,start + name.length)) {
      mentions.push({name,start,end:start+name.length})
    }
  }
  mentions.sort((a,b)=>a.start-b.start || b.end-a.end)
  const atoms = mentions.filter((m,i)=>!mentions.slice(0,i).some(a=>a.start<=m.start && a.end>=m.end))
  const pairs = atoms.flatMap((second,i)=>{
    const first = atoms[i-1]
    if (!first || first.name === second.name || !joint.test(text.slice(first.end,second.start))) return []
    return [{names:[first.name,second.name].sort(), start:first.start, end:second.end}]
  })
  const claims: string[][]=[]
  for (const match of text.matchAll(operation)) {
    const following = text.slice(match.index + match[0].length)
    // An explicit distribution among different vehicles does not assert joint control.
    if (/^(?:着|了)?(?:各自|不同的|各一|一人一|他(?:们)?各自)|^\s+(?:their respective|separate)\b/iu.test(following)) continue
    if (/驾驶$/u.test(match[0]) && !/^(?:着|了|自己|同一|那|这|一|两|辆|艘|架|台|新|旧|的|\s)*(?:[\p{Script=Han}]{0,12}(?:车|船|艇|机|舰|号)|[A-Z][\w-]*)/u.test(following)) continue
    if (/掌舵$/u.test(match[0]) && !/(?:船|艇|舰|渡轮|驾驶舱|舵轮|码头|航行)/u.test(text.slice(Math.max(0,match.index-35),match.index+35))) continue
    const before = text.slice(0,match.index)
    const pronoun = before.match(plural)
    const start = pronoun?.index ?? match.index
    const pair = pairs.filter(p=>p.end<=start).at(-1)
    if (!pair) continue
    const between = text.slice(pair.end,start)
    const sharedPredicate = /^(?:是|作为|身为| are | were )[^，,。.!！？?；;]{1,45}[，,]\s*$/iu.test(between) &&
      /^(?:曾|仍|还)?(?:一起|共同|一同|合力|\s*(?:jointly|together)\b)/iu.test(match[0]) &&
      !atoms.some(m=>m.start>=pair.end && m.start<start)
    if (!pronoun && between.trim() !== '' && !sharedPredicate) continue
    // A pronoun can refer to a joint subject in this source, including the
    // immediately preceding sentence, unless the text introduces another actor.
    if (pronoun && (between.length > 110 || between.split(/[。.!！？?\n]/u).length>2 ||
      atoms.some(m=>m.start>=pair.end && m.start<start))) continue
    const clause = text.slice(0,pronoun ? start : pair.start).split(edge).at(-1) ?? ''
    if (uncertain.test(clause)) continue
    claims.push(pair.names)
  }
  return claims
}

export function jointOperationIssue(text: string, sourceTexts: readonly string[], castNames: readonly string[]): string | undefined {
  const claims = assignments(text,castNames)
  if (!claims.length) return
  const evidence = sourceTexts.flatMap(source=>assignments(source,castNames))
  for (const claim of claims) {
    if (!evidence.some(proof=>proof[0]===claim[0] && proof[1]===claim[1])) {
      return `这段把操作交通工具的动作归给了${claim.join('和')}两人。请核对实际操作者；若只证实同乘、同行或共同执行任务，正文写到能证实的那一步。`
    }
  }
}
