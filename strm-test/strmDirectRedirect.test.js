// Direct mode (STRM_DIRECT_REDIRECT=1): resolve the upstream redirect chain
// server-side and 302 the client to the final signed CDN URL so audio bytes do
// not transit this server. Upstreams that serve bytes without a redirect fall
// back to proxying.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const Path = require('path')

const tmpRoot = fs.mkdtempSync(Path.join(os.tmpdir(), 'strm-direct-'))
global.MetadataPath = tmpRoot

const { loadStrmModules, makeRes, makeReq, streamOf } = require('./helpers/strmStubs')

function fresh(env = {}) {
  for (const key of ['STRM_DIRECT_REDIRECT', 'STRM_HEDGE_MS', 'STRM_STREAM_RETRY', 'STRM_URL_CACHE_MAX']) delete process.env[key]
  process.env.STRM_URL_CACHE_MAX = '50'
  Object.assign(process.env, env)
  return loadStrmModules()
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function makeRedirectRes() {
  const res = makeRes()
  res.redirect = (code, url) => {
    res.statusCode = code
    res.redirectUrl = url
    res.headersSent = true
    res.end()
    return res
  }
  return res
}

test('直连模式：上游 302 时客户端拿到最终 CDN 地址', async () => {
  const { strmUtils: S, axios } = fresh({ STRM_DIRECT_REDIRECT: '1', STRM_HEDGE_MS: '0' })
  const url = 'https://openlist.local/dav/track1.mp3'
  const cdn = 'https://cdn.example.com/signed/track1.mp3?token=abc'
  axios.setHandler(async () => ({
    status: 302,
    headers: { location: cdn },
    data: streamOf(''),
    request: { res: { responseUrl: url } }
  }))

  const res = makeRedirectRes()
  await S.proxyRemoteStream(url, makeReq({ range: 'bytes=0-' }), res)
  assert.strictEqual(res.statusCode, 302)
  assert.strictEqual(res.redirectUrl, cdn)

  // Second request reuses the cached signed URL without touching upstream.
  const callsBefore = axios.calls.length
  const res2 = makeRedirectRes()
  await S.proxyRemoteStream(url, makeReq({ range: 'bytes=100-' }), res2)
  assert.strictEqual(res2.statusCode, 302)
  assert.strictEqual(res2.redirectUrl, cdn)
  assert.strictEqual(axios.calls.length, callsBefore)
})

test('直连模式：上游直接出字节（无重定向）时回落代理', async () => {
  const { strmUtils: S, axios } = fresh({ STRM_DIRECT_REDIRECT: '1', STRM_HEDGE_MS: '0' })
  const url = 'https://openlist.local/dav/track2.mp3'
  const body = 'ABCDEFGHIJ'
  axios.setHandler(async (config) => ({
    status: 206,
    headers: { 'content-range': `bytes 0-${body.length - 1}/${body.length}`, 'content-length': String(body.length) },
    data: streamOf(body),
    request: { res: { responseUrl: config.url } }
  }))

  const res = makeRedirectRes()
  await S.proxyRemoteStream(url, makeReq({ range: 'bytes=0-9' }), res)
  await wait(50)
  assert.notStrictEqual(res.statusCode, 302)
  assert.strictEqual(res.body(), body)
})

test('未开启直连时保持代理行为', async () => {
  const { strmUtils: S, axios } = fresh({ STRM_HEDGE_MS: '0' })
  const url = 'https://openlist.local/dav/track3.mp3'
  const body = 'ABCDEFGHIJ'
  axios.setHandler(async (config) => ({
    status: 206,
    headers: { 'content-range': `bytes 0-${body.length - 1}/${body.length}`, 'content-length': String(body.length) },
    data: streamOf(body),
    request: { res: { responseUrl: config.url } }
  }))

  const res = makeRedirectRes()
  await S.proxyRemoteStream(url, makeReq({ range: 'bytes=0-9' }), res)
  await wait(50)
  assert.notStrictEqual(res.statusCode, 302)
  assert.strictEqual(res.body(), body)
})
