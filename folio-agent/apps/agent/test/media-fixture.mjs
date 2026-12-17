export function mediaJob(slot, kind = 'scene', references = []) {
  const referenceSHA = '1'.repeat(64)
  return {
    slot, batch: 'companion-' + slot, position: 1, round: 1, attempt: 1,
    step: 'generate', focus: 40, reason: '', referenceSHA,
    art: {
      companionCard: true, series: '测试作品', kind, placement: kind,
      brief: '雨中亮起一盏灯', imageModel: 'frozen-test-model', referenceDigest: referenceSHA, references,
    },
  }
}

export function settings(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
}
