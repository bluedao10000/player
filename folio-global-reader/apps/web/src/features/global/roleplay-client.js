const weekly = document.querySelector('.folio-weekly-updates')
if (weekly) {
  const format = new Intl.DateTimeFormat(document.documentElement.lang, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
  for (const time of weekly.querySelectorAll('time')) {
    const value = Date.parse(time.dateTime)
    if (Number.isFinite(value)) time.textContent = format.format(value)
  }
  let saving = false
  const buttons = [...weekly.querySelectorAll('[data-weekly-follow]')]
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  for (const control of buttons) {
    control.addEventListener('click', async () => {
      if (saving) return
      saving = true
      buttons.forEach(button => { button.disabled = true })
      message.remove()
      try {
        const response = await fetch(weekly.dataset.weeklyFollowPath, {
          method: 'POST', cache: 'no-store', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Reader-ID': weekly.dataset.weeklyReader },
          body: JSON.stringify({ work: control.dataset.weeklyFollow, following: control.getAttribute('aria-pressed') !== 'true' }),
        })
        if (!response.ok) throw new Error()
        location.reload()
      } catch {
        buttons.forEach(button => { button.disabled = false })
        saving = false
        message.textContent = weekly.dataset.weeklyFollowError
        weekly.prepend(message)
      }
    })
  }
}

const panel = document.querySelector('[data-episode-roleplay]')
const base = panel?.getAttribute('data-episode-roleplay')

if (panel && base) {
  const statusLine = panel.querySelector('[data-episode-status]') ?? element('p')
  statusLine.setAttribute('role', 'status')
  const body = element('div')
  const error = element('p')
  error.setAttribute('role', 'alert')
  panel.append(statusLine, body, error)
  let busy = false
  let pending
  let episode
  let scene
  let reader

  function element(tag, text) {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    return node
  }

  function button(text, act) {
    const node = element('button', text)
    node.className = 'ui-btn'
    node.type = 'button'
    node.disabled = busy
    node.addEventListener('click', act)
    return node
  }

  function idFor(key) {
    if (pending?.key === key) return pending.id
    const id = crypto.randomUUID()
    pending = { key, id }
    return id
  }

  async function request(path = '', input) {
    const headers = new Headers()
    if (reader) headers.set('X-Reader-ID', reader)
    if (input) headers.set('Content-Type', 'application/json')
    const response = await fetch(base + path, {
      cache: 'no-store', credentials: 'same-origin', headers,
      ...(input && { method: 'POST', body: JSON.stringify(input) }),
    })
    if (!response.ok) {
      const error = new Error(String(response.status))
      error.code = (await response.json().catch(() => null))?.code
      throw error
    }
    const owner = response.headers.get('X-Reader-ID')
    if (owner) reader = owner
    return response.json()
  }

  function evidence(anchors) {
    const list = element('ul')
    const unique = new Map((anchors ?? []).map(anchor => [JSON.stringify([anchor.url, anchor.label, anchor.quote]), anchor]))
    for (const anchor of unique.values()) {
      if (typeof anchor.url !== 'string' || /[\\\u0000-\u0020\u007f]/.test(anchor.url)) continue
      let url
      try { url = new URL(anchor.url, location.href) } catch { continue }
      if (!anchor.url.startsWith('#') && !(anchor.url.startsWith('/') && !anchor.url.startsWith('//')) &&
        !anchor.url.startsWith('https://')) continue
      const item = element('li')
      const link = element('a', anchor.label)
      const legacy = url.origin === location.origin && /^\/work\/([a-z0-9-]+)(?:\/(?:chapter|scene|character)\/[a-z0-9-]+)?$/.test(url.pathname)
      link.href = legacy ? url.href.replace(url.origin + '/work/', url.origin + '/en/anime/') : url.href
      item.append(link)
      if (anchor.quote) {
        const quote = element('p')
        quote.append('Original text ', element('q', anchor.quote))
        item.append(quote)
      }
      list.append(item)
    }
    return list
  }

  function predictionClues(item) {
    const clues = element('dl')
    for (const [label, text] of [
      ['Why I think so', item.support], ['One thing doesn’t add up', item.counterpoint],
      ['Keep an eye on this next time', item.watch],
    ]) clues.append(element('dt', label), element('dd', text))
    return clues
  }

  function predictions(items) {
    const container = element('div')
    for (const item of items ?? []) {
      const block = element('section')
      block.append(element('h3', item.title), predictionClues(item))
      container.append(block)
    }
    return container
  }

  const resultLabels = { confirmed: 'We called it!', refuted: 'That guess was off', open: 'This episode hasn’t answered it yet' }

  function sources(anchors) {
    if (!anchors?.length) return element('span')
    const detail = element('details')
    detail.append(element('summary', 'Revisit this scene'), evidence(anchors))
    return detail
  }

  function start(item) {
    return run(async () => renderSession(await request('/sessions', {
      id: idFor('scene/' + item.id), scene: item.id, readerIdentity: item.readerIdentity ?? '',
    })))
  }

  function notes(editorial) {
    const container = element('div')
    container.className = 'episode-roleplay-notes'
    if (editorial?.commentary?.length) {
      const heading = element('h3', 'The moment we want to talk about')
      heading.className = 'episode-roleplay-sr'
      container.append(heading)
    }
    for (const item of editorial?.commentary ?? []) {
      const article = element('article')
      article.className = 'episode-roleplay-comment'
      if (item.kind) article.append(element('small', item.kind === 'hype' ? 'The payoff' : 'The moment that hurt'))
      if (item.hook) article.append(element('h4', item.hook))
      for (const line of new Set([item.setup, item.payoff, item.text])) {
        if (line && line !== item.hook) article.append(element('p', line))
      }
      if (item.question) {
        const question = element('p', item.question)
        question.className = 'episode-roleplay-question'
        article.append(question)
      }
      const entry = episode.entries?.find(value => value.id === item.sceneId)
      if (entry) {
        const enter = button('Talk to ' + entry.characterName, () => void start(entry))
        enter.classList.add('episode-roleplay-enter')
        const previous = episode.sessions?.find(value => value.scene === entry.id)
        article.append(enter)
        if (previous) article.append(button('Open previous chat', () => run(async () => renderSession(await request('/sessions/' + previous.id)))))
      }
      const anchors = [...(item.setupEvidence ?? []), ...(item.payoffEvidence?.length ? item.payoffEvidence : item.evidence ?? [])]
      if (anchors.length) article.append(sources(anchors))
      container.append(article)
    }
    if (editorial?.facts?.length) {
      const facts = element('details')
      facts.append(element('summary', 'What happened'))
      for (const item of editorial.facts) facts.append(element('p', item.text), evidence(item.evidence))
      container.append(facts)
    }
    if (editorial?.predictions?.length) {
      const guesses = element('section')
      guesses.append(element('h3', 'What might happen next?'))
      if (episode.revision) void personalGuess(guesses, editorial.predictions, episode.revision)
      else guesses.append(predictions(editorial.predictions))
      container.append(guesses)
    }
    if (editorial?.followups?.length) {
      container.append(element('h3', 'Revisiting last episode’s predictions'))
      for (const item of editorial.followups) {
        container.append(element('strong', resultLabels[item.outcome]), element('p', item.reason), sources(item.evidence))
        if (item.prediction) container.append(predictions([item.prediction]))
      }
    }
    return container
  }

  async function personalGuess(section, items, revision) {
    try {
      const result = await request('/guess')
      const saved = result.guess?.revision === revision ? result.guess : null
      if (result.closed) {
        section.append(predictions(items), element('p', 'The next episode has aired. Predictions are closed.'))
        if (saved) section.append(element('strong', items[saved.predictionIndex]?.title), element('p', saved.note))
        return
      }
      const form = element('form')
      form.className = 'episode-roleplay-guess'
      const options = element('fieldset')
      options.append(element('legend', 'Make my prediction'))
      for (const [index, item] of items.entries()) {
        const label = element('label')
        const choice = element('input')
        choice.type = 'radio'
        choice.name = 'prediction'
        choice.value = String(index)
        choice.required = true
        choice.checked = saved?.predictionIndex === index
        label.append(choice, ' ', item.title)
        const detail = element('div')
        detail.className = 'episode-roleplay-guess-option'
        detail.append(label, predictionClues(item))
        options.append(detail)
      }
      const label = element('label', 'Anything you want to remember? (Optional)')
      const note = element('textarea')
      note.rows = 2
      note.maxLength = 300
      note.value = saved?.note ?? ''
      label.append(note)
      const save = element('button', 'Save prediction')
      save.className = 'ui-btn episode-roleplay-enter'
      const feedback = element('p', saved ? 'Your prediction is saved' : '')
      feedback.setAttribute('role', 'status')
      options.append(label, save, feedback)
      form.append(options)
      form.addEventListener('submit', async event => {
        event.preventDefault()
        if (options.disabled) return
        const selection = new FormData(form).get('prediction')
        if (typeof selection !== 'string') return
        options.disabled = true
        try {
          await request('/guess', { revision, predictionIndex: Number(selection), note: note.value.trim() || undefined })
          feedback.textContent = 'Your prediction is saved'
        } catch (error) {
          if (error.code === 'guess_closed') {
            form.remove()
            section.append(predictions(items), element('p', 'The next episode has aired. Predictions are closed.'))
          } else {
            feedback.textContent = 'Couldn’t save your prediction. Try again.'
          }
        } finally {
          options.disabled = false
        }
      })
      section.append(form)
    } catch {
      section.append(predictions(items), element('p', 'Couldn’t load your prediction.'))
    }
  }

  async function personalReveal(container) {
    try {
      const { items } = await request('/reveal')
      if (!items?.length) return
      container.append(element('h3', 'My prediction from last episode'))
      for (const item of items) {
        const article = element('article')
        article.append(element('h4', item.title))
        if (item.myNote) article.append(element('blockquote', item.myNote))
        article.append(element('strong', resultLabels[item.outcome]), element('p', item.reason), sources(item.evidence))
        container.append(article)
      }
    } catch {
      container.append(element('p', 'Couldn’t load your prediction from last episode.'))
    }
  }

  async function run(act) {
    if (busy) return
    busy = true
    body.querySelectorAll('button').forEach(node => { node.disabled = true })
    error.textContent = ''
    try {
      await act()
      pending = undefined
    } catch (failure) {
      const messages = {
        401: 'Sign in to start.',
        402: 'You’re out of credits for this billing period.',
        404: 'This scene is no longer available.',
        409: 'This scene may have changed. Return to the current scene list.',
        429: 'You’ve reached today’s chat limit.',
      }
      error.textContent = messages[failure.message] ?? 'Please try again in a moment.'
      if (failure.message === '401') {
        const link = element('a', 'Sign in')
        link.href = '/en/account'
        error.append(' ', link)
      }
    } finally {
      busy = false
      body.querySelectorAll('button').forEach(node => { node.disabled = false })
    }
  }

  function renderSession(current) {
    scene = current
    const name = current.entry?.characterName ?? 'Earlier scene'
    const back = button('Back to scenes', () => run(async () => {
      scene = undefined
      episode = await request()
      renderEpisode()
    }))
    back.classList.add('episode-roleplay-tool')
    const header = element('header')
    header.className = 'episode-roleplay-session-head'
    if (current.entry?.label && current.entry.label !== name) header.append(element('h3', current.entry.label))
    header.append(back)
    body.replaceChildren(header)
    if (current.entry) body.append(element('p', identity(current.entry)))
    if (current.opening) {
      const bubble = element('div')
      bubble.className = 'episode-roleplay-bubble'
      bubble.append(element('strong', name), element('p', current.opening))
      body.append(bubble)
    }
    const history = element('div')
    history.setAttribute('role', 'log')
    for (const turn of current.state.turns) {
      if (turn.text) history.append(element('p', 'You: ' + turn.text))
      if (turn.answer) {
        const reply = element('p')
        reply.append(element('strong', name), ' ', turn.answer)
        reply.lang = turn.locale ?? 'en'
        history.append(reply)
      }
    }
    body.append(history)
    if (current.revisionChanged) {
      body.append(element('p', 'This scene has changed. Choose a scene from the current episode.'))
      return
    }
    const mode = current.state.mode
    if (mode === 'ended') {
      body.append(element('p', 'That’s where we’ll leave it for now.'))
      return
    }
    const act = (action, value = '') => run(async () => {
      const target = '/sessions/' + scene.id
      const id = idFor(JSON.stringify([target, action, value]))
      try {
        renderSession(await request(target, { id, action, text: value, locale: 'en' }))
      } catch (failure) {
        if (failure.message !== '404') throw failure
        renderSession(await request(target))
      }
    })
    const tools = element('div')
    tools.className = 'episode-roleplay-actions episode-roleplay-tools'
    if (mode === 'acting') {
      const form = element('form')
      const label = element('label')
      const input = element('textarea')
      input.maxLength = 1500
      input.placeholder = 'What do you want to say to ' + name + '?'
      input.setAttribute('aria-label', input.placeholder)
      input.required = true
      if (!current.state.turns.some(turn => turn.text)) input.value = current.entry?.prompt ?? ''
      label.append(input)
      const send = element('button', 'Send')
      send.className = 'ui-btn episode-roleplay-enter'
      form.append(label, send)
      form.addEventListener('submit', event => {
        event.preventDefault()
        const text = input.value.trim()
        if (text) void act('speak', text)
      })
      body.append(form)
      tools.append(button('Revisit this scene', () => act('verify')), button('Think about next time', () => act('predict')))
    } else {
      if (mode === 'checking') body.append(element('p', 'That last line was improvised in character.'),
        current.evidence?.length ? evidence(current.evidence) : element('p', 'We don’t have a link back to this scene yet.'))
      if (mode === 'analysis') body.append(current.predictions?.length ? predictions(current.predictions)
        : element('p', 'There are no published predictions for this episode.'))
      tools.append(button('Return to ' + name, () => act('resume')))
    }
    tools.append(button('Let’s leave it here', () => act('exit')))
    body.append(tools)
  }

  function identity(item) {
    return item.readerIdentity ? 'Play as ' + item.readerIdentity : 'Talk as yourself'
  }

  function notice() {
    const message = element('p', 'Fan roleplay · Source scenes available')
    message.className = 'episode-roleplay-notice'
    return message
  }

  function renderEpisode() {
    body.replaceChildren()
    if (episode?.status !== 'aired') return
    if (!episode.watched) {
      const confirm = button('I’ve watched this episode', () => run(async () => {
        episode = await request('/confirm', { watched: true })
        renderEpisode()
      }))
      confirm.classList.add('episode-roleplay-enter')
      body.append(confirm)
      return
    }
    const reveal = element('section')
    reveal.className = 'episode-roleplay-reveal'
    body.append(notice())
    if (new URLSearchParams(location.search).get('continue') === '1') {
      const recent = element('section')
      recent.className = 'episode-roleplay-recent'
      recent.append(element('h3', 'Your chats'))
      for (const item of episode.sessions ?? []) {
        const entry = episode.entries?.find(value => value.id === item.scene)
        if (!entry) continue
        const row = element('div')
        row.className = 'episode-roleplay-actions'
        row.append(element('span', entry.label || entry.characterName),
          button('Open previous chat', () => run(async () => renderSession(await request('/sessions/' + item.id)))))
        recent.append(row)
      }
      if (recent.childElementCount > 1) body.append(recent)
    }
    body.append(reveal, notes(episode.editorial))
    void personalReveal(reveal)
    for (const item of episode.entries ?? []) {
      if (episode.editorial?.commentary?.some(comment => comment.sceneId === item.id)) continue
      const entry = element('section')
      entry.className = 'episode-roleplay-entry'
      const name = element('div')
      name.append(element('h3', item.label || item.characterName))
      if (item.label && item.label !== item.characterName) name.append(element('p', item.characterName))
      if (item.readerIdentity) name.append(element('p', identity(item)))
      entry.append(name)
      if (item.prompt) entry.append(element('p', item.prompt))
      const enter = button('Talk to ' + item.characterName, () => void start(item))
      enter.classList.add('episode-roleplay-enter')
      entry.append(enter)
      const previous = episode.sessions?.find(value => value.scene === item.id)
      if (previous) entry.append(button('Open previous chat', () => run(async () => renderSession(await request('/sessions/' + previous.id)))))
      body.append(entry)
    }
  }

  void run(async () => {
    episode = await request('/status')
    statusLine.textContent = 'Episode ' + episode.episode + (episode.status === 'aired' ? ' — Aired' : ' — Upcoming')
    if (episode.status === 'aired') episode = await request().catch(() => episode)
    renderEpisode()
  })
}
