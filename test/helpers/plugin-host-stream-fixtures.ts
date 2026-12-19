/* host.http.stream 测试插件模板（动态生成，不入库）：覆盖契约/流式/取消/错误分类测试入口。 */
const HOST_STREAM_ENTRY = `
let hostApi;
export async function activate(host) { hostApi = host; }
export async function deactivate() {}
function base() { return 'http://127.0.0.1:__UPSTREAM_PORT__'; }
function one(q, k) { return Array.isArray(q[k]) ? q[k][0] : q[k]; }
async function collect(stream) {
  let total = 0; let chunks = 0; let max = 0; let text = '';
  for await (const chunk of stream.body) {
    total += chunk.length; chunks += 1; max = Math.max(max, chunk.length);
    text += Buffer.from(chunk).toString('utf8');
  }
  return { total, chunks, max, text };
}
async function handleInner(request, response) {
  const p = request.path;
  const q = request.query || {};
  if (p === '/get') {
    const r = await hostApi.http.stream({ url: base() + String(one(q, 'path') || '/json') });
    const body = await collect(r);
    return response.json(200, { status: r.status, headers: r.headers, keys: Object.keys(r).sort(), text: body.text });
  }
  if (p === '/head') {
    const r = await hostApi.http.stream({ url: base() + '/json', method: 'HEAD' });
    const body = await collect(r);
    return response.json(200, { status: r.status, headers: r.headers, total: body.total });
  }
  if (p === '/empty' || p === '/not-modified') {
    const r = await hostApi.http.stream({ url: base() + (p === '/empty' ? '/empty' : '/not-modified') });
    const body = await collect(r);
    return response.json(200, { status: r.status, total: body.total });
  }
  if (p === '/binary') {
    const r = await hostApi.http.stream({ url: base() + '/binary' });
    const bytes = [];
    for await (const chunk of r.body) for (const value of chunk) bytes.push(value);
    return response.json(200, { status: r.status, bytes });
  }
  if (p === '/sse') {
    const r = await hostApi.http.stream({ url: base() + '/sse-short' });
    response.status(r.status);
    response.setHeader('content-type', r.headers['content-type'] || 'text/event-stream');
    for await (const chunk of r.body) await response.write(chunk);
    await response.end();
    return;
  }
  if (p === '/big') {
    const r = await hostApi.http.stream({ url: base() + '/big' });
    const body = await collect(r);
    return response.json(200, { status: r.status, total: body.total, chunks: body.chunks, maxChunk: body.max });
  }
  if (p === '/sse-stream') {
    const r = await hostApi.http.stream({ url: base() + '/slow-sse' });
    response.status(r.status);
    response.setHeader('content-type', r.headers['content-type'] || 'text/event-stream');
    for await (const chunk of r.body) await response.write(chunk);
    await response.end();
    return;
  }
  if (p === '/post-string' || p === '/post-bytes' || p === '/post-iterable') {
    const r = await postStream(p, q);
    const body = await collect(r);
    return response.json(200, { status: r.status, text: body.text });
  }
  if (p === '/headers') {
    const r = await hostApi.http.stream({
      url: base() + '/echo-headers',
      headers: { authorization: 'Bearer up-secret', 'x-trace': 'keep' },
    });
    const body = await collect(r);
    return response.json(200, { status: r.status, serverSeen: JSON.parse(body.text).headers });
  }
  if (p === '/both') {
    const direct = await hostApi.http.request({ url: base() + '/json' });
    const r = await hostApi.http.stream({ url: base() + '/json' });
    const body = await collect(r);
    return response.json(200, { requestStatus: direct.status, streamStatus: r.status, streamText: body.text });
  }
  if (p === '/abort-method') return abortMethod(response);
  if (p === '/abort-break') return abortBreak(response);
  if (p === '/abort-signal') return abortSignal(response);
  if (p === '/hang-head') {
    const r = await hostApi.http.stream({ url: base() + '/hang-head' });
    return response.json(200, { status: r.status });
  }
  if (p === '/timeout-body') {
    async function* body() { yield new Uint8Array(10); await new Promise(() => {}); }
    const r = await hostApi.http.stream({ url: base() + '/echo-body', method: 'POST', body: body() });
    return response.json(200, { status: r.status });
  }
  if (p === '/invalid' || p === '/invalid-url' || p === '/invalid-method' || p === '/get-body' || p === '/unknown-field' || p === '/bad-header' || p === '/internal-field') {
    await invalidCall(p);
    return response.json(200, { unexpected: true });
  }
  return response.text(404, 'nf');
}
async function postStream(p, q) {
  if (p === '/post-string') {
    const size = Number(one(q, 'size') || 1100000);
    return hostApi.http.stream({ url: base() + '/echo-body', method: 'POST', headers: { 'content-type': 'text/plain' }, body: 's'.repeat(size) });
  }
  if (p === '/post-bytes') {
    const size = Number(one(q, 'size') || 1200000);
    return hostApi.http.stream({ url: base() + '/echo-body', method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(size).fill(98) });
  }
  const chunks = Number(one(q, 'chunks') || 70);
  async function* body() { for (let i = 0; i < chunks; i += 1) yield new Uint8Array(16384).fill(99); }
  return hostApi.http.stream({ url: base() + '/echo-body', method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: body() });
}
async function invalidCall(p) {
  if (p === '/invalid') return hostApi.http.stream({ url: base() + '/json', timeoutMs: 100 });
  if (p === '/invalid-url') return hostApi.http.stream({ url: 'ftp://example.com/x' });
  if (p === '/invalid-method') return hostApi.http.stream({ url: base() + '/json', method: 'TRACE' });
  if (p === '/get-body') return hostApi.http.stream({ url: base() + '/json', method: 'GET', body: 'x' });
  if (p === '/unknown-field') return hostApi.http.stream({ url: base() + '/json', extra: true });
  if (p === '/internal-field') return hostApi.http.stream({ url: base() + '/json', _streamBody: true });
  return hostApi.http.stream({ url: base() + '/json', headers: { 'x-bad': 'a' + String.fromCharCode(13) + String.fromCharCode(10) + 'b' } });
}
async function abortMethod(response) {
  const r = await hostApi.http.stream({ url: base() + '/slow-sse' });
  let first = false;
  for await (const chunk of r.body) { first = chunk.length > 0; r.abort(); break; }
  let after = 'none';
  try { for await (const _chunk of r.body) after = 'data'; after = 'done'; } catch (e) { after = 'error:' + (e && e.code); }
  return response.json(200, { first, after });
}
async function abortBreak(response) {
  const r = await hostApi.http.stream({ url: base() + '/slow-sse' });
  let count = 0;
  for await (const _chunk of r.body) { count += 1; if (count >= 1) break; }
  return response.json(200, { count });
}
async function abortSignal(response) {
  const ctrl = new AbortController();
  const r = await hostApi.http.stream({ url: base() + '/slow-sse', signal: ctrl.signal });
  let first = false;
  for await (const _chunk of r.body) { first = true; ctrl.abort(); }
  let done = false;
  try { for await (const _chunk of r.body) { done = true; } done = true; } catch { done = true; }
  return response.json(200, { first, aborted: ctrl.signal.aborted, done });
}
export async function handleHttp(request, response) {
  try {
    return await handleInner(request, response);
  } catch (e) {
    return response.json(200, { errorCode: (e && e.code) || 'error', errorMessage: String(e && e.message) });
  }
}
`;

export function hostStreamEntry(upstreamPort: number): string {
  return HOST_STREAM_ENTRY.replaceAll('__UPSTREAM_PORT__', String(upstreamPort));
}
