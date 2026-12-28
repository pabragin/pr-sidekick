const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadContent } = require('./page')

const PULL_REQUEST = 'https://github.com/octo/repo/pull/1/files'
const ANCHOR = 'f'.repeat(64)
const POLL_MS = 1100

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const pageButton = page => page.document.getElementById('pr-sidekick-button')

function diff(lines) {
  const rows = lines.map(line => `<tr><td data-diff-cell="line-number" data-diff-side="right" data-line-number="${line}"></td><td>code</td></tr>`)
  return `<div id="diff-${ANCHOR}"><table>${rows.join('')}</table></div>`
}

function message(page, payload) {
  return new Promise(resolve => {
    let answered = false
    page.chrome.runtime.onMessage.fire(payload, {}, answer => {
      answered = true
      resolve(answer)
    })
    setTimeout(() => answered || resolve(undefined), 3000)
  })
}

test('a pull request page gets the review button and an issue page its own', async t => {
  const page = await loadContent(t, PULL_REQUEST)
  assert.equal(pageButton(page).textContent, 'Review with Sidekick')
  const issue = await loadContent(t, 'https://github.com/octo/repo/issues/4')
  assert.equal(pageButton(issue).textContent, 'Investigate with Sidekick')
})

test('other pages get no button', async t => {
  for (const url of ['https://github.com/octo/repo', 'https://github.com/octo/repo/pulls', 'https://github.com/settings/profile']) {
    const page = await loadContent(t, url)
    assert.equal(pageButton(page), null, url)
  }
})

test('a click made by a script of the page starts nothing', async t => {
  const page = await loadContent(t, PULL_REQUEST)
  pageButton(page).click()
  await page.settle()
  assert.deepEqual(page.sent('review-request'), [])
})

test('the button follows navigation inside GitHub', async t => {
  const page = await loadContent(t, PULL_REQUEST)
  page.window.history.pushState({}, '', '/octo/repo/issues/4')
  await wait(POLL_MS)
  assert.equal(pageButton(page).textContent, 'Investigate with Sidekick')
  page.window.history.pushState({}, '', '/octo/repo')
  await wait(POLL_MS)
  assert.equal(pageButton(page), null)
})

test('a button left by an older copy of the extension is replaced', async t => {
  const page = await loadContent(t, PULL_REQUEST, '<button id="pr-sidekick-button" data-label="Review with Sidekick">stale</button>')
  assert.equal(page.document.querySelectorAll('#pr-sidekick-button').length, 1)
  assert.equal(pageButton(page).textContent, 'Review with Sidekick')
})

test('the tab title carries the state of the run and survives a title change by the page', async t => {
  const page = await loadContent(t, PULL_REQUEST)
  page.chrome.runtime.onMessage.fire({ type: 'run-state', state: 'running' }, {}, () => {})
  assert.equal(page.document.title, '⏳ Page title')
  page.chrome.runtime.onMessage.fire({ type: 'run-state', state: 'done' }, {}, () => {})
  assert.equal(page.document.title, '✅ Page title')
  page.document.title = 'New title from GitHub'
  await wait(POLL_MS)
  assert.equal(page.document.title, '✅ New title from GitHub')
  page.chrome.runtime.onMessage.fire({ type: 'run-state', state: null }, {}, () => {})
  assert.equal(page.document.title, 'New title from GitHub')
})

test('a line of the diff is found, marked and its range too', async t => {
  const page = await loadContent(t, PULL_REQUEST, diff([10, 11, 12, 13]))
  const answer = await message(page, { type: 'reveal', anchor: ANCHOR, line: 11, endLine: 12 })
  assert.equal(answer.found, true)
  const marked = [...page.document.querySelectorAll('tr.pr-sidekick-revealed td[data-line-number]')].map(cell => cell.dataset.lineNumber)
  assert.deepEqual(marked, ['11', '12'])
})

test('a collapsed file is expanded to reach the line', async t => {
  const page = await loadContent(t, PULL_REQUEST, `<div id="diff-${ANCHOR}"><button aria-label="Expand file">open</button><table></table></div>`)
  const file = page.document.getElementById(`diff-${ANCHOR}`)
  file.querySelector('button').addEventListener('click', () => {
    file.querySelector('table').innerHTML = '<tr><td data-diff-cell="line-number" data-diff-side="right" data-line-number="5"></td></tr>'
  })
  assert.equal((await message(page, { type: 'reveal', anchor: ANCHOR, line: 5, endLine: 5 })).found, true)
})

test('selected text is reported once per change', async t => {
  const page = await loadContent(t, PULL_REQUEST, '<p id="text">alpha beta</p>')
  const select = async () => {
    page.window.getSelection().selectAllChildren(page.document.getElementById('text'))
    page.document.dispatchEvent(new page.window.Event('selectionchange'))
    await wait(400)
  }
  await select()
  await select()
  assert.deepEqual(page.sent('selection'), [{ type: 'selection', text: 'alpha beta' }])
})

test('when the extension is reloaded the old page script removes its button and stops', async t => {
  const page = await loadContent(t, PULL_REQUEST)
  page.chrome.runtime.id = undefined
  await wait(POLL_MS)
  assert.equal(pageButton(page), null)
})
