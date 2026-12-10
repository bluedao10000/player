import { leaseCliState } from './sqlite-runtime.ts'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { openUsage } from './model-api.ts'
import { runProductionModel } from './production-model.ts'
import { validateEpisodeSourceProposal } from './episode-source-task.ts'
import { parseStateConfig } from './agent-config.ts'

const [casesFile, stateDir, verifiedRuleFile] = process.argv.slice(2)
if (!casesFile || !stateDir) throw Error('用法: node src/episode-source-cli.ts <episodes.json> <私有状态目录> [已验证规则.json]')
const cases = JSON.parse(await readFile(casesFile, 'utf8'))
const rule = verifiedRuleFile ? JSON.parse(await readFile(verifiedRuleFile, 'utf8')).sourceRules : undefined
const state = rule ? undefined : parseStateConfig(process.env, stateDir)
let writableDir: string | undefined
// 校验失败时把原因交回模型改一版；规则仍要过同一套确定性检查。
let feedback = ''
for (let attempt = 1; ; attempt++) {
  try {
    const result = await validateEpisodeSourceProposal(cases, async (sample) => {
      if (rule) return { value: rule }
      if (!writableDir) {
        writableDir = leaseCliState(state)
        openUsage(writableDir)
      }
      return runProductionModel(writableDir, randomUUID(), attempt, 1, 'source_rule',
        JSON.stringify(sample) + (feedback ? '\n上一次规则未通过校验：' + feedback : ''))
    })
    console.log(JSON.stringify(result, null, 2))
    break
  } catch (error) {
    if (rule || attempt >= 2 || !(error instanceof Error)) throw error
    feedback = error.message
  }
}
