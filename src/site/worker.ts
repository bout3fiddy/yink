import { site_fetch, type Assets } from './markdown'

export default {
  fetch(request: Request, env: { readonly ASSETS: Assets }): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const page = [
      '/',
      '/index.html',
      '/index.md',
      '/llms.txt',
      '/docs',
      '/demo',
      '/demo/',
      '/demo.html',
    ].includes(path)
    if (url.hostname === 'tldraw-sync.com' && (page || path.startsWith('/docs/'))) {
      url.hostname = 'yink.app'
      return Promise.resolve(Response.redirect(url.href, 307))
    }
    return site_fetch(request, env.ASSETS)
  },
}
