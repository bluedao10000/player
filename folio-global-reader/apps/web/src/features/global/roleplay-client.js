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

  function element(tag, text) {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    return node
  }

  function button(text, act) {
    const node = element('button', text)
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
    const response = await fetch(base + path, {
      cache: 'no-store', credentials: 'same-origin',
      ...(input && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
    })
    if (!response.ok) throw new Error(String(response.status))
    return response.json()
  }

  function evidence(anchors) {
    const list = element('ul')
    for (const anchor of anchors ?? []) {
      const url = new URL(anchor.url, location.href)
      if (url.protocol !== 'https:' && url.origin !== location.origin) continue
      const item = element('li')
      const link = element('a', anchor.label)
      link.href = url.href
      item.append(link)
      if (anchor.quote) item.append(element('p', 'Original text: “' + anchor.quote + '”'))
      list.append(item)
    }
    return list
  }

  function predictions(items) {
    const container = element('div')
    for (const item of items ?? []) {
      const block = element('section')
      block.append(element('h3', item.title), element('p', 'Evidence for: ' + item.support),
        element('p', 'Evidence against: ' + item.counterpoint), element('p', 'What to look for: ' + item.watch))
      container.append(block)
    }
    return container
  }

  function notes(editorial) {
    const container = element('div')
    if (editorial?.predictions?.length) container.append(element('h3', 'What might happen next?'), predictions(editorial.predictions))
    for (const [heading, passages] of [['The choice this scene hinges on', editorial?.commentary], ['What happened', editorial?.facts]]) {
      if (!passages?.length) continue
      container.append(element('h3', heading))
      for (const item of passages) container.append(element('p', item.text), evidence(item.evidence))
    }
    if (editorial?.followups?.length) {
      container.append(element('h3', 'Revisiting last episode’s predictions'))
      for (const item of editorial.followups) {
        const result = { confirmed: 'Confirmed', refuted: 'Refuted', open: 'Still open' }[item.outcome]
        container.append(element('p', result + ': ' + item.reason), evidence(item.evidence))
        if (item.prediction) container.append(predictions([item.prediction]))
      }
    }
    return container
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
    body.replaceChildren(button('Back to scenes', () => run(async () => {
      scene = undefined
      episode = await request()
      renderEpisode()
    })), element('h3', name))
    if (current.entry) body.append(element('p', current.entry.label + ' · ' + identity(current.entry) + ' · Fan dramatization'))
    if (current.opening) body.append(element('p', current.opening))
    const history = element('div')
    history.setAttribute('role', 'log')
    for (const turn of current.state.turns) {
      if (turn.text) history.append(element('p', 'You: ' + turn.text))
      if (turn.answer) {
        const reply = element('p', name + ': ' + turn.answer)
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
      body.append(element('p', 'Conversation ended.'))
      return
    }
    const act = (action, value = '', recommended = false) => run(async () => {
      const target = '/sessions/' + scene.id
      const id = idFor(JSON.stringify([target, action, value, recommended]))
      try {
        renderSession(await request(target, { id, action, text: value, recommended, locale: 'en' }))
      } catch (failure) {
        if (failure.message !== '404') throw failure
        renderSession(await request(target))
      }
    })
    if (mode === 'acting') {
      const form = element('form')
      const label = element('label', 'What do you want to say?')
      const input = element('textarea')
      input.maxLength = 1500
      input.required = true
      label.append(input)
      form.append(label, element('button', 'Send'))
      form.addEventListener('submit', event => {
        event.preventDefault()
        const text = input.value.trim()
        if (text) void act('speak', text)
      })
      body.append(form)
      if (!current.state.turns.some(turn => turn.text) && current.entry?.prompt) {
        body.append(button(current.entry.prompt, () => act('speak', current.entry.prompt, true)))
      }
      body.append(button('Check the evidence', () => act('verify')), button('Analyze next episode', () => act('predict')))
    } else {
      if (mode === 'checking') body.append(element('p', 'The dialogue above was improvised. Revisit the published scene below.'),
        current.evidence?.length ? evidence(current.evidence) : element('p', 'There are no source anchors for this scene yet.'))
      if (mode === 'analysis') body.append(current.predictions?.length ? predictions(current.predictions)
        : element('p', 'There are no published predictions for this episode.'))
      body.append(button('Return to ' + name, () => act('resume')))
    }
    body.append(button('End chat', () => act('exit')))
  }

  function identity(item) {
    return item.readerIdentity ? 'Play as ' + item.readerIdentity : 'Talk as yourself'
  }

  function renderEpisode() {
    body.replaceChildren()
    if (episode?.status !== 'aired') return
    if (!episode.watched) {
      body.append(button('I’ve watched this episode', () => run(async () => {
        episode = await request('/confirm', { watched: true })
        renderEpisode()
      })))
      return
    }
    for (const item of episode.entries ?? []) {
      const entry = element('section')
      entry.append(element('p', item.characterName + ' · ' + item.label + ' · ' + identity(item) + ' · Fan dramatization'))
      entry.append(button(item.prompt, () => run(async () => renderSession(await request('/sessions', {
        id: idFor('scene/' + item.id), scene: item.id, readerIdentity: item.readerIdentity ?? '',
      })))))
      const previous = episode.sessions?.find(value => value.scene === item.id)
      if (previous) entry.append(button('Open previous chat', () => run(async () => renderSession(await request('/sessions/' + previous.id)))))
      body.append(entry)
    }
    body.append(notes(episode.editorial))
  }

  void run(async () => {
    episode = await request('/status')
    statusLine.textContent = [episode.title, 'Episode ' + episode.episode, episode.status === 'aired' ? 'Aired' : 'Upcoming'].filter(Boolean).join(' · ')
    if (episode.status === 'aired') episode = await request().catch(() => episode)
    renderEpisode()
  })
}
