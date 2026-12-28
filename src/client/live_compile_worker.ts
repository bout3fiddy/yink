import { compile_error, live_compile } from './live_compile'

// Generated at build time. There is no runtime import from a CDN or a mounted file.
declare const __LIVE_RUNTIME__: string
declare const __LIVE_STYLE__: string

const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'font-src data:',
  'img-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

function base64(text: string) {
  const bytes = new TextEncoder().encode(text)
  let result = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    result += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(result)
}

function preview(source: string, data: string, key: string) {
  const csp = policy.replace('KEY', key)
  const code = JSON.stringify(live_compile(source)).replace(/</g, '\\u003c')
  const input = JSON.stringify(data).replace(/</g, '\\u003c')
  const html = '<!doctype html><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
    '<meta name="referrer" content="no-referrer">' +
    '<style>' + __LIVE_STYLE__ + '</style><div id="root"></div>' +
    '<script nonce="' + key + '">' + __LIVE_RUNTIME__ + '\n' +
    'YinkLive.start(' + code + ',JSON.parse(' + input + '),"' + key + '")</script>'
  return base64(html)
}

self.onmessage = ({ data: { source, data, key } }) => {
  try {
    postMessage({ document: preview(source, data, key) })
  } catch (error) {
    postMessage({ error: compile_error(error) })
  }
}
