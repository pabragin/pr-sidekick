const markdown = window.markdownit({ html: false, linkify: false }).disable('image')
const SANITIZER_OPTIONS = { USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'] }
const FILE_REFERENCE_PATTERN = /^((?:[\w@.+-]+\/)*[\w@.+-]+\.[A-Za-z0-9]+|(?:[\w@.+-]+\/)+[\w@.+-]+):(\d+)(?:-\d+)?$/

function linkFileReferences(container) {
  for (const code of container.querySelectorAll('code')) {
    if (code.closest('pre, a')) continue
    const match = code.textContent.trim().match(FILE_REFERENCE_PATTERN)
    if (!match) continue
    const link = document.createElement('a')
    link.className = 'file-link'
    link.href = '#'
    link.dataset.path = match[1]
    link.dataset.line = match[2]
    code.replaceWith(link)
    link.append(code)
  }
}

function renderMarkdown(text) {
  const container = document.createElement('div')
  container.className = 'markdown'
  container.innerHTML = DOMPurify.sanitize(markdown.render(text), SANITIZER_OPTIONS)
  for (const link of container.querySelectorAll('a')) {
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  linkFileReferences(container)
  for (const table of container.querySelectorAll('table')) {
    const wrapper = document.createElement('div')
    wrapper.className = 'table-scroll'
    table.replaceWith(wrapper)
    wrapper.append(table)
  }
  return container
}
