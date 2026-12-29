const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadBackground } = require('./harness')

const PULL_REQUEST = 'https://github.com/octo/repo/pull/1'
const KEY = 'octo/repo#1'
const CLONE = { type: 'repos', repo: 'octo/repo', roots: ['/code'], candidates: [{ path: '/code/repo', branch: 'main' }] }
const ENGINES = [
  { id: 'claude', resumable: true },
  { id: 'cursor', resumable: false },
]

async function startReview(background, url = PULL_REQUEST, request = { mode: 'review' }) {
  await background.send({ type: 'start', url, tabId: 1, request })
  const port = background.ports[background.ports.length - 1]
  await background.emit(port, CLONE)
  return port
}

function runMessage(port) {
  return port.posted.find(message => message.type === 'run')
}

test('a review resolves the clone and starts a run with full access', async () => {
  const background = loadBackground({ engines: ENGINES, selection: { engine: 'claude', model: 'opus' } })
  const port = await startReview(background)
  const run = runMessage(port)
  assert.equal(port.posted[0].type, 'resolve')
  assert.deepEqual(
    { mode: run.mode, path: run.path, kind: run.kind, pr: run.pr, engine: run.engine, model: run.model, access: run.access, worktree: run.worktree },
    { mode: 'review', path: '/code/repo', kind: 'pr', pr: 1, engine: 'claude', model: 'opus', access: 'full', worktree: false },
  )
  assert.equal(background.chat(KEY).running, true)
})

test('streamed text is appended to one answer and a step starts a new one', async () => {
  const background = loadBackground({ engines: ENGINES })
  const port = await startReview(background)
  await background.emit(port, { type: 'text', text: 'Hello', append: false })
  await background.emit(port, { type: 'text', text: ' world', append: true })
  await background.emit(port, { type: 'step', text: 'Read a.js' })
  await background.emit(port, { type: 'text', text: 'Report', append: false })
  await background.emit(port, { type: 'done', duration_ms: 65000 })
  const chat = background.chat(KEY)
  assert.deepEqual(
    chat.entries.map(entry => `${entry.kind}:${entry.text}`),
    ['user:Review octo/repo #1', 'text:Hello world', 'step:Read a.js', 'text:Report', 'summary:Done in 1m 05s'],
  )
  assert.equal(chat.running, false)
  assert.equal(port.disconnected, true)
})

test('messages of another request are ignored', async () => {
  const background = loadBackground({ engines: ENGINES })
  const port = await startReview(background)
  port.posted[0] = { ...port.posted[0], id: 'someone-else' }
  await background.emit(port, { type: 'text', text: 'leak', append: false })
  assert.equal(background.chat(KEY).entries.length, 1)
})

test('a review remembers its head commit, the files and whose pull request it is', async () => {
  const background = loadBackground({ engines: ENGINES })
  const port = await startReview(background)
  await background.emit(port, { type: 'change', head: 'abc', files: ['a.js'], own: true, fixable: true, access: 'full' })
  const chat = background.chat(KEY)
  assert.deepEqual([chat.reviewHead, chat.latestHead, chat.files, chat.own, chat.fixable], ['abc', 'abc', ['a.js'], true, true])
})

test('a follow-up resumes the session of the same agent and place', async () => {
  const background = loadBackground({ engines: ENGINES })
  const review = await startReview(background)
  await background.emit(review, { type: 'session', session_id: 'session-1' })
  await background.emit(review, { type: 'text', text: 'Verdict', append: false })
  await background.emit(review, { type: 'done', duration_ms: 1 })
  const ask = await startReview(background, PULL_REQUEST, { mode: 'ask', text: 'why?' })
  assert.equal(runMessage(ask).session_id, 'session-1')
  assert.equal(runMessage(ask).history, undefined)
})

test('another agent gets the conversation instead of the session', async () => {
  const background = loadBackground({ engines: ENGINES })
  const review = await startReview(background)
  await background.emit(review, { type: 'session', session_id: 'session-1' })
  await background.emit(review, { type: 'text', text: 'Verdict', append: false })
  await background.emit(review, { type: 'done', duration_ms: 1 })
  background.data.local.selection = { engine: 'cursor', model: 'default' }
  const ask = await startReview(background, PULL_REQUEST, { mode: 'ask', text: 'why?' })
  assert.equal(runMessage(ask).session_id, undefined)
  assert.deepEqual(runMessage(ask).history, [{ question: 'Review octo/repo #1', answer: 'Verdict' }])
})

test('the isolated worktree makes a run read-only, and a posting action leaves it', async () => {
  const background = loadBackground({ engines: ENGINES, options: { worktree: true } })
  const review = await startReview(background)
  assert.deepEqual([runMessage(review).access, runMessage(review).worktree], ['read', true])
  await background.emit(review, { type: 'done', duration_ms: 1 })
  const action = await startReview(background, PULL_REQUEST, { mode: 'ask', text: 'Approve', label: 'Approve', action: true })
  assert.deepEqual([runMessage(action).access, runMessage(action).worktree], ['full', false])
})

test('an issue page runs in the clone even with the worktree option', async () => {
  const background = loadBackground({ engines: ENGINES, options: { worktree: true } })
  const port = await startReview(background, 'https://github.com/octo/repo/issues/9', { mode: 'ask', text: 'why?', page: 'https://github.com/octo/repo/issues/9' })
  const run = runMessage(port)
  assert.deepEqual([run.kind, run.pr, run.access, run.worktree], ['issue', 9, 'read', false])
})

test('ten pages can run at once by default', async () => {
  const background = loadBackground({ engines: ENGINES })
  for (let number = 1; number <= 11; number += 1) {
    await background.send({ type: 'start', url: `https://github.com/octo/repo/pull/${number}`, tabId: number, request: { mode: 'review' } })
  }
  assert.equal(background.ports.length, 10)
  assert.match(background.chat('octo/repo#11').entries[0].text, /^10 requests are already in progress/)
})

test('the limit of pages running at once follows the option', async () => {
  const background = loadBackground({ engines: ENGINES, options: { parallel: 3 } })
  for (const number of [1, 2, 3, 4]) {
    await background.send({ type: 'start', url: `https://github.com/octo/repo/pull/${number}`, tabId: number, request: { mode: 'review' } })
  }
  assert.equal(background.ports.length, 3)
  assert.match(background.chat('octo/repo#4').entries[0].text, /already in progress/)
})

test('the notice about the limit goes away when another page finishes', async () => {
  const background = loadBackground({ engines: ENGINES, options: { parallel: 1 } })
  const review = await startReview(background)
  const other = 'https://github.com/octo/repo/pull/2'
  for (const attempt of [1, 2]) await background.send({ type: 'start', url: other, tabId: 2, request: { mode: 'review' } })
  assert.equal(background.chat('octo/repo#2').entries.length, 1)
  await background.emit(review, { type: 'done', duration_ms: 1 })
  assert.deepEqual(background.chat('octo/repo#2').entries, [])
  await background.send({ type: 'start', url: other, tabId: 2, request: { mode: 'review' } })
  assert.equal(background.ports.length, 2)
})

test('failing checks unlock the CI actions until the next check', async () => {
  const background = loadBackground({ engines: ENGINES })
  const failing = await startReview(background, PULL_REQUEST, { mode: 'ci' })
  await background.emit(failing, { type: 'checks', failing: 2 })
  await background.emit(failing, { type: 'done', duration_ms: 1 })
  assert.deepEqual(background.chat(KEY).unlocked, ['ci'])
  const passing = await startReview(background, PULL_REQUEST, { mode: 'ci' })
  await background.emit(passing, { type: 'done', duration_ms: 0 })
  assert.deepEqual(background.chat(KEY).unlocked, [])
})

test('a second start on the same page is ignored while the first runs', async () => {
  const background = loadBackground({ engines: ENGINES })
  await startReview(background)
  await background.send({ type: 'start', url: PULL_REQUEST, tabId: 1, request: { mode: 'review' } })
  assert.equal(background.ports.length, 1)
})

test('stop sends a cancel to the host', async () => {
  const background = loadBackground({ engines: ENGINES })
  const port = await startReview(background)
  await background.send({ type: 'cancel', key: KEY })
  assert.deepEqual(port.posted[port.posted.length - 1], { type: 'cancel' })
})

test('with no clone the panel can point to a folder', async () => {
  const background = loadBackground({ engines: ENGINES })
  await background.send({ type: 'start', url: PULL_REQUEST, tabId: 1, request: { mode: 'review' } })
  const port = background.ports[0]
  await background.emit(port, { type: 'repos', repo: 'octo/repo', roots: ['/code'], candidates: [] })
  assert.equal(background.chat(KEY).entries[1].kind, 'clone')
  await background.send({ type: 'link-repo', key: KEY, path: '~/git/repo' })
  assert.deepEqual(port.posted[port.posted.length - 1].type, 'link')
  await background.emit(port, { type: 'link-error', message: 'no remote' })
  assert.equal(background.chat(KEY).entries[2].text, 'no remote')
  await background.emit(port, CLONE)
  assert.equal(runMessage(port).path, '/code/repo')
})

test('the panel learns whether the local host is ready, outdated or missing', async () => {
  const background = loadBackground()
  await background.send({ type: 'panel-opened' })
  await background.emit(background.ports[0], { type: 'engines', host_version: 3, engines: ENGINES })
  assert.deepEqual(background.data.local.host, { state: 'ready', version: 3 })
  assert.equal(background.data.local.engines.length, 2)
  await background.send({ type: 'check-engines' })
  await background.emit(background.ports[1], { type: 'engines', engines: ENGINES })
  assert.deepEqual(background.data.local.host, { state: 'outdated', version: 0 })
  await background.send({ type: 'check-engines' })
  background.ports[2].fail('Specified native messaging host not found.')
  await background.settle()
  assert.deepEqual(background.data.local.host, { state: 'missing', reason: 'Specified native messaging host not found.' })
})

test('updating the local host asks the host and then checks it again', async () => {
  const background = loadBackground({ host: { state: 'outdated', version: 2 } })
  await background.send({ type: 'update-host' })
  assert.deepEqual(background.ports[0].posted[0], { type: 'update' })
  assert.equal(background.data.local.host.updating, true)
  await background.emit(background.ports[0], { type: 'updated' })
  assert.equal(background.ports[1].posted[0].type, 'engines')
  await background.emit(background.ports[1], { type: 'engines', host_version: 3, engines: ENGINES })
  assert.deepEqual(background.data.local.host, { state: 'ready', version: 3 })
})

test('a failed update keeps the reason for the panel', async () => {
  const background = loadBackground({ host: { state: 'outdated', version: 2 } })
  await background.send({ type: 'update-host' })
  await background.emit(background.ports[0], { type: 'update-error', message: 'git pull failed: diverged' })
  assert.deepEqual(background.data.local.host, { state: 'outdated', version: 2, updating: false, error: 'git pull failed: diverged' })
  await background.send({ type: 'update-host' })
  background.ports[1].fail('host exited')
  await background.settle()
  assert.match(background.data.local.host.error, /Run this in a terminal instead/)
})

test('addressing review comments starts a fresh full-access run and unlocks the replies', async () => {
  const background = loadBackground({ engines: ENGINES, options: { worktree: true } })
  const review = await startReview(background)
  await background.emit(review, { type: 'session', session_id: 'session-1' })
  await background.emit(review, { type: 'done', duration_ms: 1 })
  const threads = await startReview(background, PULL_REQUEST, { mode: 'threads', label: 'Address review comments', action: true, unlocks: 'threads' })
  const message = runMessage(threads)
  assert.deepEqual([message.mode, message.session_id, message.access], ['threads', undefined, 'full'])
  assert.deepEqual(background.chat(KEY).unlocked, ['threads'])
  assert.equal(background.chat(KEY).entries.at(-1).text, 'Address review comments')
})

test('the badge counts running requests and marks a finished one until it is seen', async () => {
  const background = loadBackground({ engines: ENGINES })
  const port = await startReview(background)
  assert.equal(background.shown.badge, '1')
  assert.deepEqual({ ...background.data.session.activity[KEY] }, { label: 'octo/repo #1', url: 'https://github.com/octo/repo/pull/1', state: 'running' })
  await background.emit(port, { type: 'done', duration_ms: 1 })
  assert.equal(background.shown.badge, '✓')
  assert.equal(background.data.session.activity[KEY].state, 'done')
  assert.deepEqual(background.shown.marks.slice(-1), [[1, 'done']])
  await background.send({ type: 'seen', key: KEY })
  assert.equal(background.shown.badge, '')
  assert.equal(JSON.stringify(background.data.session.activity), '{}')
  assert.deepEqual(background.shown.marks.slice(-1), [[1, null]])
  assert.deepEqual(background.shown.cleared, [KEY])
})

test('a notification is sent only when asked for and the result is still unseen', async () => {
  const wait = () => new Promise(resolve => setTimeout(resolve, 1700))
  const silent = loadBackground({ engines: ENGINES })
  await silent.emit(await startReview(silent), { type: 'done', duration_ms: 1 })
  const seen = loadBackground({ engines: ENGINES, options: { notify: true } })
  await seen.emit(await startReview(seen), { type: 'done', duration_ms: 1 })
  await seen.send({ type: 'seen', key: KEY })
  const unseen = loadBackground({ engines: ENGINES, options: { notify: true } })
  await unseen.emit(await startReview(unseen), { type: 'done', duration_ms: 1 })
  await wait()
  assert.deepEqual([silent.shown.notifications.length, seen.shown.notifications.length], [0, 0])
  assert.equal(unseen.shown.notifications.length, 1)
  assert.equal(unseen.shown.notifications[0].id, KEY)
  assert.match(unseen.shown.notifications[0].message, /finished$/)
})

test('a review carries the findings dismissed in this repository', async () => {
  const background = loadBackground({ engines: ENGINES, 'dismissed:octo/repo': ['1. **Low: typo**'] })
  const review = await startReview(background)
  assert.deepEqual(runMessage(review).dismissed, ['1. **Low: typo**'])
  await background.emit(review, { type: 'done', duration_ms: 1 })
  const ask = await startReview(background, PULL_REQUEST, { mode: 'ask', text: 'why?' })
  assert.equal(runMessage(ask).dismissed, undefined)
})

test('the review queue comes from the host and a failure is an empty answer', async () => {
  const background = loadBackground({ engines: ENGINES })
  const pending = background.send({ type: 'queue' })
  await background.settle()
  const items = [{ repo: 'octo/repo', number: 3, title: 'Fix it', url: 'https://github.com/octo/repo/pull/3', author: 'ann' }]
  await background.emit(background.ports[0], { type: 'queue', items })
  assert.deepEqual(background.ports[0].posted[0], { type: 'queue' })
  const failing = loadBackground({ engines: ENGINES })
  const failed = failing.send({ type: 'queue' })
  await failing.settle()
  failing.ports[0].fail('gone')
  assert.equal(JSON.stringify(await failed), '[{"items":null}]')
  assert.equal(JSON.stringify(await pending), JSON.stringify([{ items }]))
})

test('a usage limit ends the run with a card that can repeat the request', async () => {
  const background = loadBackground({ engines: ENGINES })
  const port = await startReview(background)
  await background.emit(port, { type: 'limited', message: 'limit reached', resets_at: 5, window: 'five_hour' })
  const entry = background.chat(KEY).entries[1]
  assert.deepEqual([entry.kind, entry.engine, entry.request.mode], ['limit', 'claude', 'review'])
  assert.equal(background.chat(KEY).running, false)
})
