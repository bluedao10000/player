#!/usr/bin/env node
/**
 * Real-browser acceptance verification & 35-50s silent video recording for folio-chat-companion-demo.
 * Covers all Section 8 & Section 9 checks against a live Vite server.
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const qaDir = path.join(root, 'art', 'qa')
const BASE_URL = process.env.DEMO_URL || 'http://127.0.0.1:4173'
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

fs.mkdirSync(qaDir, { recursive: true })

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`)
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return true
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

async function ensureServer() {
  if (await waitForServer(BASE_URL, 1500)) {
    return { proc: null, startedByUs: false }
  }
  const proc = spawn('pnpm', ['preview', '--host', '127.0.0.1', '--port', '4173'], {
    cwd: root,
    stdio: 'pipe',
    env: process.env,
  })
  const ok = await waitForServer(BASE_URL, 15000)
  if (!ok) {
    proc.kill('SIGTERM')
    throw new Error(`Preview server failed to start on ${BASE_URL}`)
  }
  return { proc, startedByUs: true }
}

async function sendChat(page, text) {
  const input = page.getByTestId('chat-input')
  await input.fill(text)
  await page.getByTestId('send-btn').click()
}

async function waitTurnCount(page, count, timeout = 8000) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('[data-testid="character-reply"]').length >= expected,
    count,
    { timeout },
  )
}

async function getCompanionState(page) {
  return page.evaluate(() => {
    const shell = document.querySelector('.chat-shell')
    return {
      action: shell?.getAttribute('data-companion-action') || '',
      phase: shell?.getAttribute('data-companion-phase') || '',
      frame: Number(shell?.getAttribute('data-companion-frame') || -1),
      x: Number(shell?.getAttribute('data-companion-x') || 0),
    }
  })
}

async function verifyCanvasHasPixels(page, selector = '[data-testid="companion-actor"] canvas') {
  return page.evaluate((sel) => {
    const c = document.querySelector(sel)
    if (!c) return { ok: false, reason: 'canvas not found' }
    const ctx = c.getContext('2d')
    if (!ctx) return { ok: false, reason: 'no 2d ctx' }
    const img = ctx.getImageData(0, 0, c.width, c.height).data
    let opaque = 0
    let transparent = 0
    for (let i = 3; i < img.length; i += 4) {
      if (img[i] > 100) opaque++
      else if (img[i] === 0) transparent++
    }
    return { ok: opaque > 200 && transparent > 200, width: c.width, height: c.height, opaque, transparent }
  }, selector)
}

async function runAcceptanceSuite(browser) {
  const report = {
    timestamp: new Date().toISOString(),
    environment: 'Simulated Chromium viewports (not physical mobile hardware)',
    viewports: {},
    checks: [],
    consoleErrors: [],
    pageErrors: [],
    failedNetwork: [],
  }

  // 1. Multi-viewport layout & zero-occlusion verification
  const viewports = [
    { name: '390x844', width: 390, height: 844 },
    { name: '430x932', width: 430, height: 932 },
    { name: '1440x900', width: 1440, height: 900 },
    { name: '320x568', width: 320, height: 568 },
    { name: '390x380-keyboard', width: 390, height: 380 },
  ]

  for (const vp of viewports) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2 })
    const page = await ctx.newPage()
    page.on('console', (m) => {
      if (m.type() === 'error') report.consoleErrors.push(`${vp.name}: ${m.text()}`)
    })
    page.on('pageerror', (err) => report.pageErrors.push(`${vp.name}: ${err.message}`))
    page.on('response', (res) => {
      if (res.status() >= 400) report.failedNetwork.push(`${vp.name}: ${res.status()} ${res.url()}`)
    })

    await page.goto(BASE_URL, { waitUntil: 'networkidle' })
    await page.waitForTimeout(1400)

    const layoutCheck = await page.evaluate(() => {
      const input = document.querySelector('[data-testid="chat-input"]')?.getBoundingClientRect()
      const sendBtn = document.querySelector('[data-testid="send-btn"]')?.getBoundingClientRect()
      const opening = document.querySelector('[data-testid="opening-block"]')?.getBoundingClientRect()
      const actor = document.querySelector('[data-testid="companion-actor"]')?.getBoundingClientRect()
      const miniAvatar = document.querySelector('[data-testid="compact-header-avatar"]')?.getBoundingClientRect()
      return {
        scrollOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        inputVisible: Boolean(input && input.width > 120 && input.bottom <= window.innerHeight + 1),
        sendVisible: Boolean(sendBtn && sendBtn.width >= 34 && sendBtn.right <= window.innerWidth + 1),
        openingVisible: Boolean(opening && opening.height > 40),
        actorRect: actor ? { x: Math.round(actor.x), y: Math.round(actor.y), w: Math.round(actor.width), h: Math.round(actor.height) } : null,
        miniAvatarVisible: Boolean(miniAvatar && miniAvatar.width >= 30),
      }
    })

    assert(!layoutCheck.scrollOverflowX, `${vp.name} horizontal overflow`)
    assert(layoutCheck.inputVisible, `${vp.name} input not visible`)
    assert(layoutCheck.sendVisible, `${vp.name} send button not visible`)
    assert(layoutCheck.openingVisible, `${vp.name} opening not visible`)

    if (vp.name === '390x380-keyboard') {
      assert(layoutCheck.miniAvatarVisible, `${vp.name} should collapse to compact header avatar`)
    } else {
      const px = await verifyCanvasHasPixels(page)
      assert(px.ok, `${vp.name} companion canvas did not render atlas pixels: ${JSON.stringify(px)}`)
      layoutCheck.canvasPixels = px
    }

    if (vp.name !== '390x380-keyboard') {
      await page.screenshot({ path: path.join(qaDir, `screen-${vp.name}.png`) })
    }
    report.viewports[vp.name] = layoutCheck
    await ctx.close()
  }

  // 2. Full interactive Section 8 acceptance matrix on 390x844
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const page = await ctx.newPage()
  page.on('console', (m) => {
    if (m.type() === 'error') report.consoleErrors.push(`e2e: ${m.text()}`)
  })
  page.on('pageerror', (err) => report.pageErrors.push(`e2e: ${err.message}`))

  await page.goto(BASE_URL, { waitUntil: 'networkidle' })

  // Check entrance walk -> settles to idle
  const s0 = await getCompanionState(page)
  await page.waitForTimeout(2600)
  const s1 = await getCompanionState(page)
  assert(s1.x >= s0.x, `Entrance walk should move right (${s0.x} -> ${s1.x})`)
  assert(s1.action === 'idle', `Companion should settle to idle after entrance, got ${s1.action}`)
  report.checks.push({ name: 'Entrance walk & idle settle', pass: true, detail: `x: ${s0.x} -> ${s1.x}, action=${s1.action}` })

  // Set delay=0 for crisp deterministic functional checks
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.getByRole('tab', { name: '延迟与异常测试' }).click()
  await page.getByTestId('delay-0').click()
  await page.getByTestId('demo-tools-toggle-btn').click()

  // Same sentence, different prior context (A: rare seed -> walk; B: hurtful note -> idle)
  await sendChat(page, '上次你找的稀有种子，我拿到了')
  await waitTurnCount(page, 1)
  await sendChat(page, '你想看看吗？')
  await waitTurnCount(page, 2)
  const stateSeed = await getCompanionState(page)
  assert(stateSeed.action === 'walk' || stateSeed.phase === 'curious_step' || stateSeed.x !== s1.x, `Context A should trigger curious step, got ${JSON.stringify(stateSeed)}`)

  await sendChat(page, '要给你看一眼吗')
  await waitTurnCount(page, 3)

  await page.getByTestId('reset-session-btn').click()
  await page.waitForTimeout(300)
  await sendChat(page, '有人把嘲笑我的话写在纸上，我很难受')
  await waitTurnCount(page, 1)
  await sendChat(page, '你想看看吗？')
  await waitTurnCount(page, 2)
  const stateHurt = await getCompanionState(page)
  assert(stateHurt.action === 'idle', `Context B should stay quietly idle, got ${stateHurt.action}`)
  await sendChat(page, '要给你看一眼吗')
  await waitTurnCount(page, 3)
  const stateHurt2 = await getCompanionState(page)
  assert(stateHurt2.action === 'idle', `Context B paraphrase should stay quietly idle, got ${stateHurt2.action}`)
  report.checks.push({ name: 'Same sentence different context (A vs B + paraphrase)', pass: true })

  // Keyword misfire prevention
  await page.getByTestId('reset-session-btn').click()
  await sendChat(page, '我好开心')
  await waitTurnCount(page, 1)
  await sendChat(page, '我装得很开心，其实很难过')
  await waitTurnCount(page, 2)
  assert((await getCompanionState(page)).action === 'idle', 'Emotional reversal must not roll/walk')
  await sendChat(page, '先别逗我，坐一会儿吧')
  await waitTurnCount(page, 3)
  assert((await getCompanionState(page)).action === 'idle', 'Quiet request must stay idle')
  report.checks.push({ name: 'Avoid keyword misfires (reversal & quiet)', pass: true })

  // Blush vs self-attributed running blush
  await page.getByTestId('reset-session-btn').click()
  await sendChat(page, '你刚才是不是脸红了？')
  await waitTurnCount(page, 1)
  const shyState = await getCompanionState(page)
  assert(shyState.action === 'shy', `Blush tease should trigger shy, got ${shyState.action}`)
  await page.waitForTimeout(1600)
  assert((await getCompanionState(page)).action === 'idle', 'Shy must return to idle')

  await sendChat(page, '我脸红是因为跑步，和你没关系')
  await waitTurnCount(page, 2)
  assert((await getCompanionState(page)).action === 'idle', 'Self-attributed running blush must NOT trigger shy')
  report.checks.push({ name: 'Blush vs self-attribution', pass: true })

  // Roll & context + negation
  await page.getByTestId('reset-session-btn').click()
  await page.waitForTimeout(1500)
  await sendChat(page, '这儿有块软垫，你能打个滚吗？')
  await waitTurnCount(page, 1)
  const rollStart = await getCompanionState(page)
  assert(rollStart.action === 'roll', `Relaxed roll invitation must trigger roll, got ${rollStart.action}`)
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(qaDir, 'screen-roll-mid.png') })
  await page.waitForTimeout(950)
  assert((await getCompanionState(page)).action === 'idle', 'Roll must land back to idle')

  // Reset -> sad -> same invitation -> holds back
  await page.getByTestId('reset-session-btn').click()
  await sendChat(page, '今天我很难过，先安静陪我吧')
  await waitTurnCount(page, 1)
  await sendChat(page, '这儿有块软垫，你能打个滚吗？')
  await waitTurnCount(page, 2)
  assert((await getCompanionState(page)).action === 'idle', 'Roll after sadness must be suppressed')

  // Negation: 别打滚
  await page.getByTestId('reset-session-btn').click()
  await sendChat(page, '别打滚')
  await waitTurnCount(page, 1)
  assert((await getCompanionState(page)).action === 'idle', 'Negated roll must stay idle')
  report.checks.push({ name: 'Roll context gate & negation', pass: true })

  // Drag clamping & tap reaction
  const actorBox = await page.getByTestId('companion-actor').boundingBox()
  assert(actorBox, 'companion-actor bounding box missing')
  await page.mouse.move(actorBox.x + actorBox.width / 2, actorBox.y + actorBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(actorBox.x + 260, actorBox.y + actorBox.height / 2, { steps: 6 })
  await page.mouse.up()
  const afterDrag = await getCompanionState(page)
  assert(afterDrag.x <= 360 && afterDrag.x >= 20, `Dragged x out of bounds: ${afterDrag.x}`)
  assert(afterDrag.action === 'idle', `Should settle to idle after drag release, got ${afterDrag.action}`)
  report.checks.push({ name: 'Drag within bounds & settle', pass: true, detail: `x=${afterDrag.x}` })

  // Late 3s reply isolation after immediate reset + Reroll + History restore without replay
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.getByRole('tab', { name: '延迟与异常测试' }).click()
  await page.getByTestId('delay-3000').click()
  await page.getByTestId('demo-tools-toggle-btn').click()

  await sendChat(page, '你刚才是不是脸红了？')
  await page.waitForTimeout(300)
  await page.getByTestId('reset-session-btn').click()
  await page.waitForTimeout(3200)
  const turnsAfterLate = await page.locator('[data-testid="chat-turn"]').count()
  assert(turnsAfterLate === 0, `Late reply leaked into new session! turns=${turnsAfterLate}`)

  // Restore delay=0, test reroll + consecutive same action + page reload no replay
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.getByRole('tab', { name: '延迟与异常测试' }).click()
  await page.getByTestId('delay-0').click()
  await page.getByTestId('demo-tools-toggle-btn').click()

  await sendChat(page, '你刚才是不是脸红了？')
  await waitTurnCount(page, 1)
  const firstAns = await page.locator('[data-testid="character-reply"] .character-answer').first().textContent()
  await page.waitForTimeout(1500)
  await page.getByTestId('reroll-btn').click()
  const rerolledState = await getCompanionState(page)
  assert(rerolledState.action === 'shy', `Reroll of flustered reply must replay shy, got ${rerolledState.action}`)
  const secondAns = await page.locator('[data-testid="character-reply"] .character-answer').first().textContent()
  assert(secondAns !== firstAns, 'Reroll should return a distinct answer variant')

  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  const restoredTurns = await page.locator('[data-testid="character-reply"]').count()
  assert(restoredTurns === 1, `History should restore 1 turn, got ${restoredTurns}`)
  const restoredState = await getCompanionState(page)
  assert(restoredState.action === 'idle', `Restored history must NOT replay entrance/turn animation, got ${restoredState.action}`)
  report.checks.push({ name: 'Late reply isolation, reroll replay & history restore no-replay', pass: true })

  // Faults & Accessibility (disconnect, missing roll, invalid mood, reduced motion, hide)
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.getByRole('tab', { name: '动作试播 & 逐帧' }).click()
  await page.getByTestId('preview-action-roll').click()
  await page.getByTestId('preview-toggle-pause').click()
  await page.getByTestId('preview-next-frame').click()
  await page.screenshot({ path: path.join(qaDir, 'screen-inspector.png') })

  await page.getByRole('tab', { name: '延迟与异常测试' }).click()
  const checkboxes = page.locator('[data-testid="fault-controls"] input[type="checkbox"]')
  // 1) Disconnect reply
  await checkboxes.nth(0).check()
  await page.getByTestId('demo-tools-toggle-btn').click()
  await sendChat(page, '测试断开连接')
  await page.waitForSelector('[data-testid="reply-error-notice"]')
  // Uncheck disconnect & retry
  await page.getByTestId('demo-tools-toggle-btn').click()
  await checkboxes.nth(0).uncheck()
  // 2) Missing roll action
  await checkboxes.nth(1).check()
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.getByTestId('retry-turn-btn').click()
  await sendChat(page, '这儿有块软垫，你能打个滚吗？')
  await page.waitForTimeout(200)
  assert((await getCompanionState(page)).action === 'idle', 'Missing roll asset must safely fall back to idle')

  // Uncheck missing roll, test invalid mood
  await page.getByTestId('demo-tools-toggle-btn').click()
  await checkboxes.nth(1).uncheck()
  await checkboxes.nth(3).check()
  await page.getByTestId('demo-tools-toggle-btn').click()
  await sendChat(page, '测试非法情绪字段')
  await page.waitForTimeout(200)
  assert((await getCompanionState(page)).action === 'idle', 'Invalid mood must fall back to calm/idle')
  await page.getByTestId('demo-tools-toggle-btn').click()
  await checkboxes.nth(3).uncheck()
  await page.getByTestId('demo-tools-toggle-btn').click()

  // Settings: Hide companion & reduced motion
  await page.getByTestId('settings-toggle-btn').click()
  await page.getByTestId('toggle-hide-companion').check()
  assert((await page.locator('[data-testid="companion-actor"]').count()) === 0, 'Hide companion toggle must hide actor')
  await page.getByTestId('toggle-hide-companion').uncheck()
  await page.getByTestId('toggle-reduced-motion').check()
  await page.getByTestId('settings-toggle-btn').click()
  await sendChat(page, '这儿有块软垫，你能打个滚吗？')
  await page.waitForTimeout(200)
  assert((await getCompanionState(page)).action === 'idle', 'Reduced motion must keep resting idle frame')
  await page.getByTestId('settings-toggle-btn').click()
  await page.getByTestId('toggle-reduced-motion').uncheck()
  await page.getByTestId('settings-toggle-btn').click()
  report.checks.push({ name: 'Fault tolerance (disconnect/missing-action/invalid-mood) & accessibility', pass: true })

  // 20-turn reading + scroll preservation + IME Enter guard
  await page.getByTestId('reset-session-btn').click()
  // Test IME composing Enter does not submit
  const chatInput = page.getByTestId('chat-input')
  await chatInput.fill('正在选词输入中')
  await chatInput.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  })
  await page.waitForTimeout(150)
  assert((await page.locator('[data-testid="chat-turn"]').count()) === 0, 'IME composing Enter must NOT send')

  for (let i = 1; i <= 20; i++) {
    await sendChat(page, `第 ${i} 轮测试长中文阅读体验：今天药铺里晒了不少甘草和茯苓，顺便记录一下不同光照下色泽的变化。`)
  }
  await waitTurnCount(page, 20, 12000)

  // Scroll UP to read history and verify scrollTop stays preserved
  const scrolledTop = await page.evaluate(() => {
    const pane = document.querySelector('[data-testid="chat-thread"]')
    pane.scrollTop = 120
    pane.dispatchEvent(new Event('scroll'))
    return pane.scrollTop
  })
  await page.waitForTimeout(450)
  const afterScrollWait = await page.evaluate(() => document.querySelector('[data-testid="chat-thread"]').scrollTop)
  assert(Math.abs(afterScrollWait - scrolledTop) < 30, `Scroll position jumped from ${scrolledTop} to ${afterScrollWait}`)
  report.checks.push({ name: '20-turn reading, IME guard & history scroll preservation', pass: true, detail: `scrollTop kept at ${afterScrollWait}px` })

  assert(report.consoleErrors.length === 0, `Console errors found: ${report.consoleErrors.join('; ')}`)
  assert(report.pageErrors.length === 0, `Page errors found: ${report.pageErrors.join('; ')}`)
  assert(report.failedNetwork.length === 0, `Failed network requests: ${report.failedNetwork.join('; ')}`)

  await ctx.close()
  return report
}

async function recordDemoVideo(browser) {
  const videoTmpDir = path.join(qaDir, '_video_tmp')
  fs.rmSync(videoTmpDir, { recursive: true, force: true })
  fs.mkdirSync(videoTmpDir, { recursive: true })

  // Record crisp full-frame 390x844 mobile portrait chat experience (exact viewport match -> zero gray bars)
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    recordVideo: {
      dir: videoTmpDir,
      size: { width: 390, height: 844 },
    },
  })
  const page = await ctx.newPage()
  const video = page.video()

  // 1. Clean chat open (Demo Tools hidden) -> watch Maomao walk in, settle & blink (~5.5s)
  await page.goto(BASE_URL, { waitUntil: 'networkidle' })
  await page.waitForTimeout(5200)

  // 2. Ask blush question -> watch shy reaction at real 84px chat scale (~6.5s)
  await page.getByTestId('chat-input').click()
  await page.keyboard.type('你刚才是不是脸红了？', { delay: 75 })
  await page.waitForTimeout(350)
  await page.getByTestId('send-btn').click()
  await page.waitForTimeout(4200)

  // 3. Relaxed roll invitation -> watch full forward somersault & landing (~6.5s)
  await page.getByTestId('chat-input').click()
  await page.keyboard.type('这儿有块软垫，你能打个滚吗？', { delay: 65 })
  await page.waitForTimeout(350)
  await page.getByTestId('send-btn').click()
  await page.waitForTimeout(4200)

  // 4. Sad context -> then same roll invitation -> holds back playfulness (~10s)
  await page.getByTestId('chat-input').click()
  await page.keyboard.type('今天我很难过，先安静陪我吧', { delay: 65 })
  await page.waitForTimeout(300)
  await page.getByTestId('send-btn').click()
  await page.waitForTimeout(2600)

  await page.getByTestId('chat-input').click()
  await page.keyboard.type('这儿有块软垫，你能打个滚吗？', { delay: 55 })
  await page.waitForTimeout(300)
  await page.getByTestId('send-btn').click()
  await page.waitForTimeout(3600)

  // 5. Open Demo Tools -> show slow-motion walk (0.5x), shy (light + dark bg), roll (0.25x & frame step) (~15s)
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.waitForTimeout(800)

  await page.getByTestId('preview-action-walk').click()
  await page.getByTestId('preview-speed-0.5').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(3200)

  await page.getByTestId('preview-action-shy').click()
  await page.getByTestId('preview-bg-light').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(2400)
  await page.getByTestId('preview-bg-dark').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(1600)

  await page.getByTestId('preview-action-roll').click()
  await page.getByTestId('preview-speed-0.25').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(4200)

  // Step frame-by-frame to inspect inverted mid-roll & landing cleanly
  await page.getByTestId('preview-toggle-pause').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(400)
  await page.getByTestId('preview-next-frame').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(600)
  await page.getByTestId('preview-next-frame').click()
  await page.evaluate(() => { const d = document.querySelector('.demo-drawer'); if (d) d.scrollTop = 0 })
  await page.waitForTimeout(600)

  // Close Demo Tools to return to clean chat layout
  await page.getByTestId('demo-tools-toggle-btn').click()
  await page.waitForTimeout(1800)

  await ctx.close()
  const rawWebm = await video.path()
  const outWebm = path.join(qaDir, 'demo-recording.webm')
  const outMp4 = path.join(qaDir, 'demo-recording.mp4')
  fs.copyFileSync(rawWebm, outWebm)
  fs.rmSync(videoTmpDir, { recursive: true, force: true })

  // Transcode to crisp H.264 silent MP4 (yuv420p, faststart) via ffmpeg or standalone imageio-ffmpeg fallback
  let transcoded = false
  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        outWebm,
        '-an',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '20',
        '-preset',
        'medium',
        '-movflags',
        '+faststart',
        outMp4,
      ],
      { stdio: 'pipe' },
    )
    transcoded = true
  } catch {
    try {
      const py = `import subprocess, imageio_ffmpeg; subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-i', ${JSON.stringify(outWebm)}, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'medium', '-movflags', '+faststart', ${JSON.stringify(outMp4)}], check=True)`
      execFileSync('uv', ['run', '--with', 'imageio-ffmpeg', 'python3', '-c', py], { stdio: 'pipe' })
      transcoded = true
    } catch {
      transcoded = false
    }
  }

  return {
    webm: path.relative(root, outWebm),
    mp4: transcoded ? path.relative(root, outMp4) : null,
    sizeBytes: fs.statSync(transcoded ? outMp4 : outWebm).size,
  }
}

async function main() {
  const { proc, startedByUs } = await ensureServer()
  let browser
  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu-sandbox'],
    })

    console.log('[qa:browser] Running Section 8 & 9 automated acceptance checks...')
    const report = await runAcceptanceSuite(browser)
    console.log(`[qa:browser] All ${report.checks.length} acceptance suites & ${Object.keys(report.viewports).length} viewports PASSED!`)

    console.log('[qa:browser] Recording real browser demo video (~42-48s silent MP4)...')
    const videoInfo = await recordDemoVideo(browser)
    report.video = videoInfo
    fs.writeFileSync(path.join(qaDir, 'browser-qa-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
    console.log(
      `[qa:browser] Recorded video (${(videoInfo.sizeBytes / 1024 / 1024).toFixed(2)} MB) -> ${videoInfo.mp4 || videoInfo.webm}`,
    )
  } finally {
    if (browser) await browser.close()
    if (startedByUs && proc) proc.kill('SIGTERM')
  }
}

main().catch((err) => {
  console.error('[qa:browser] FAILED:', err)
  process.exit(1)
})
