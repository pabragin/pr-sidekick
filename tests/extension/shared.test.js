const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadShared } = require('./harness')

const evaluate = loadShared()
const parsePage = url => JSON.parse(evaluate(`JSON.stringify(parsePage(${JSON.stringify(url)}))`))

test('a pull request page', () => {
  assert.deepEqual(parsePage('https://github.com/octo/repo/pull/12/changes#diff-abc'), {
    kind: 'pr',
    repo: 'octo/repo',
    number: 12,
    key: 'octo/repo#12',
    label: 'octo/repo #12',
  })
})

test('an issue page', () => {
  const page = parsePage('https://github.com/octo/repo/issues/7')
  assert.equal(page.kind, 'issue')
  assert.equal(page.number, 7)
})

test('any other repository page', () => {
  assert.deepEqual(parsePage('https://github.com/octo/repo/blob/main/a.py#L3-L9'), { kind: 'repo', repo: 'octo/repo', key: 'octo/repo', label: 'octo/repo' })
  assert.equal(parsePage('https://github.com/octo/repo').kind, 'repo')
})

test('pages that are not a repository', () => {
  for (const url of ['https://github.com/settings/profile', 'https://github.com/octo', 'https://example.com/octo/repo/pull/1', '', null]) {
    assert.equal(parsePage(url), null, String(url))
  }
})

test('durations', () => {
  assert.equal(evaluate('formatDuration(4200)'), '4s')
  assert.equal(evaluate('formatDuration(125000)'), '2m 05s')
})
