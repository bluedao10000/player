// Local operator entry point. Every request has a rehearsal-only identity.
import { setTimeout as delay } from 'node:timers/promises'
import { topics, type Work } from './growth-content.ts'

const [run, port = '4312'] = process.argv.slice(2)
if (!run || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(run) || !/^\d{1,5}$/.test(port))
  throw Error(
    '用法：node apps/agent/src/growth-rehearsal.ts <运行编号> [本机 Agent 端口]',
  )
async function send(work: Work, action: string) {
  const response = await fetch(
    'http://127.0.0.1:' + port + '/internal/growth',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'rehearsal', run, work, action }),
      signal: AbortSignal.timeout(15000),
    },
  )
  if (!response.ok)
    throw Error('Agent ' + response.status + ' ' + (await response.text()))
  return response.json()
}
for (const work of Object.keys(topics) as Work[]) {
  let result = await send(work, 'prepare')
  const deadline = Date.now() + 60000
  while (result.state !== 'completed') {
    if (result.error || result.state === 'aborted' || Date.now() > deadline)
      throw Error(JSON.stringify(result))
    await delay(250)
    result = await send(work, 'status')
  }
  console.log(JSON.stringify(await send(work, 'measure')))
}
