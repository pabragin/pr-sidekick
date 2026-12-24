const markdown = window.markdownit({ html: false, linkify: false }).disable('image')
const SANITIZER_OPTIONS = { USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'] }

function renderMarkdown(text) {
  const container = document.createElement('div')
  container.className = 'markdown'
  container.innerHTML = DOMPurify.sanitize(markdown.render(text), SANITIZER_OPTIONS)
  for (const link of container.querySelectorAll('a')) {
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  for (const table of container.querySelectorAll('table')) {
    const wrapper = document.createElement('div')
    wrapper.className = 'table-scroll'
    table.replaceWith(wrapper)
    wrapper.append(table)
  }
  return container
}
