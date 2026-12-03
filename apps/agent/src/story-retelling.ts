import type { Assertion, Segment } from './story-intelligence.ts'

// Measure how much of the proposed narration can be reconstructed from long
// source phrases even when the editor has changed connectives and punctuation.
export function reusedNarrationAt(segments: Segment[], cards: Assertion[], castNames: readonly string[] = [], detectCopiedSentences = false): number | undefined {
  const prose = segments.filter(part=>part.type !== 'hook')
  if (!prose.length) return
  const quoted = /“([^”\n]{1,96})”|「([^」\n]{1,96})」|"([^"\n]{1,96})"/gu
  const protectedStrings = new Set([...castNames,...cards.map(c=>c.title)].filter(s=>s && s.length>=2))
  for (const {text} of cards) {
    for (const match of text.matchAll(quoted)) {
      const content = match.slice(1).find(Boolean)!
      if ([...content].length<=24 || !/\p{Script=Han}/u.test(content) && content.trim().split(/\s+/u).length<=8) {
        protectedStrings.add(content)
      }
    }
  }
  const phrases = [...protectedStrings].sort((a,b)=>b.length-a.length)
  const tokens = (text: string) => {
    for (const phrase of phrases) text = text.replaceAll(phrase,'\0')
    return text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\p{N}]+|\0/gu) ?? []
  }
  // Five characters distinguish a Chinese phrase. For space-delimited prose,
  // four consecutive words perform the same role, independent of punctuation.
  function key(units: string[], index: number) {
    const width = /\p{Script=Latin}/u.test(units[index]) ? 4 : 5
    if (index+width>units.length) return
    const span = units.slice(index,index+width)
    if (span.includes('\0')) return
    return {phrase:span.join('\t'),width}
  }
  const sourcePhrases = new Set<string>()
  for (const card of cards) {
    const units=tokens(card.text)
    for (let i=0;i<units.length;i++) {
      const gram = key(units,i)
      if (gram) sourcePhrases.add(gram.phrase)
    }
  }
  // A short paragraph can copy the entire resolution while the rest of the
  // answer is original. Count complete source sentences separately from grams.
  const sourceSentences = new Set<string>()
  for (const card of detectCopiedSentences ? cards : []) {
    for (const sentence of card.text.split(/[。！？.!?\n]+/u)) {
      const units = tokens(sentence)
      const minimum = /\p{Script=Han}/u.test(sentence) ? 14 : 10
      if (units.filter(unit => unit !== '\0').length >= minimum)
        sourceSentences.add(units.join('\t'))
    }
  }
  let total = 0, covered = 0, largestMatch = 0, largestIndex = 0
  for (const part of prose) {
    if (sourceSentences.size && part.text.split(/[。！？.!?\n]+/u).some(sentence => sourceSentences.has(tokens(sentence).join('\t'))))
      return segments.indexOf(part)
    const units=tokens(part.text)
    const reused = new Set<number>()
    for (let i=0;i<units.length;i++) {
      const gram=key(units,i)
      if (!gram || !sourcePhrases.has(gram.phrase)) continue
      for (let j=i;j<i+gram.width;j++) reused.add(j)
    }
    const count=units.filter(unit=>unit!=='\0').length
    const minimum=/\p{Script=Han}/u.test(part.text) ? 28 : 18
    const index = segments.indexOf(part)
    if (reused.size>=minimum && reused.size>=count*0.55) return index
    if (reused.size>largestMatch) {
      largestMatch=reused.size
      largestIndex=index
    }
    total+=count
    covered+=reused.size
  }
  if (covered>=40 && covered>=total*0.55) return largestIndex
}

export function reusesNarration(segments: Segment[], cards: Assertion[], castNames: readonly string[] = []): boolean {
  return reusedNarrationAt(segments,cards,castNames) !== undefined
}
