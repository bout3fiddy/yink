export type Assets = { fetch(request: Request): Promise<Response> }

export const page_markdown = '/index.md'
const page_markdown_link = `<${page_markdown}>; rel="alternate"; type="text/markdown"`

export function wants_markdown(accept: string | null): boolean {
  if (accept === null) return false
  let markdown = 0
  let html = 0
  for (const part of accept.split(',')) {
    const [type = '', ...parameters] = part.split(';').map((piece) => piece.trim().toLowerCase())
    let weight = 1
    for (const parameter of parameters) {
      const [name, value] = parameter.split('=').map((piece) => piece.trim())
      if (name === 'q') weight = Number(value)
    }
    if (!(weight >= 0 && weight <= 1)) weight = 0
    if (type === 'text/markdown') markdown = Math.max(markdown, weight)
    if (type === 'text/html') html = Math.max(html, weight)
  }
  return markdown > 0 && markdown >= html
}

function negotiated(response: Response, type: string | null): Response {
  const headers = new Headers(response.headers)
  headers.append('Vary', 'Accept')
  headers.set('Link', page_markdown_link)
  if (type !== null) headers.set('Content-Type', type)
  const { status, statusText } = response
  return new Response(response.body, { status, statusText, headers })
}

export async function site_fetch(request: Request, assets: Assets): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname !== '/') return assets.fetch(request)

  const method = request.method
  if (method !== 'GET' && method !== 'HEAD') return assets.fetch(request)

  if (wants_markdown(request.headers.get('Accept'))) {
    const markdown = await assets.fetch(new Request(new URL(page_markdown, url), { method }))
    return negotiated(markdown, 'text/markdown; charset=utf-8')
  }
  return negotiated(await assets.fetch(request), null)
}
