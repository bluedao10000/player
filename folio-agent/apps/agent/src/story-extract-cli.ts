// Pipe a knowledge story-sources JSON array to this command, then send its one
// candidate to knowledge story-propose. SQLite restores an identical model step.
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { openUsage, profile } from './model-api.ts'
import { runProductionModel } from './production-model.ts'
import { bindExtraction, extractionInput, promptVersion } from './story-extraction.ts'

const [domain,subject,predicate,key,object,...extra]=process.argv.slice(2)
if (!domain || !subject || !predicate || !key || extra.length) throw Error('usage: story-extract-cli DOMAIN SUBJECT PREDICATE KEY [OBJECT] < sources.json')
let input=''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) {
  input+=chunk
  if (Buffer.byteLength(input)>96_000) throw Error('请限定本次提取所需的段落')
}
const sources=JSON.parse(input)
const target={domain,subject,predicate,key,...(object && {object})}
const task=JSON.stringify(extractionInput(sources,target))
const model=profile('content').model
const id=createHash('sha256').update(JSON.stringify([promptVersion,model,task])).digest('hex')
const dir=dirname(process.env.AGENT_DB_PATH??join(homedir(),'.local/share/folio/agent.sqlite'))
await mkdir(dir,{recursive:true})
openUsage(dir)
const completed=await runProductionModel(dir,id,1,1,'story',task)
console.log(JSON.stringify(bindExtraction(sources,target,completed.value,completed.model)))
