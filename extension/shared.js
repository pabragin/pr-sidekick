const HOST_NAME = 'com.pr_sidekick.host'
const PR_URL_PATTERN = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/
const DEFAULT_SELECTION = { engine: 'claude', model: 'default' }
const READ_ACCESS = 'read'
const FULL_ACCESS = 'full'
const MS_PER_SECOND = 1000
const SECONDS_PER_MINUTE = 60
const PERCENT = 100
const LIMIT_WINDOW_LABELS = { five_hour: '5-hour', seven_day: 'weekly' }

function parsePullRequest(url) {
  const match = (url || '').match(PR_URL_PATTERN)
  if (!match) return null
  const repo = `${match[1]}/${match[2]}`
  return { repo, number: Number(match[3]), key: `${repo}#${match[3]}`, label: `${repo} #${match[3]}` }
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / MS_PER_SECOND))
  if (seconds < SECONDS_PER_MINUTE) return `${seconds}s`
  return `${Math.floor(seconds / SECONDS_PER_MINUTE)}m ${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}s`
}

function formatReset(unixSeconds) {
  const reset = new Date(unixSeconds * MS_PER_SECOND)
  const time = reset.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (reset.toDateString() === new Date().toDateString()) return time
  return `${reset.toLocaleDateString([], { weekday: 'long' })}, ${time}`
}

function limitWindowLabel(window) {
  return LIMIT_WINDOW_LABELS[window] || 'usage'
}

function chatStorageKey(key) {
  return `chat:${key}`
}

function folderStorageKey(repo) {
  return `folder:${repo}`
}
