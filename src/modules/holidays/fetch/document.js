/* S4-23 C2：单地址拉取；所有 host/SSRF、deadline 与缓存依赖由根门面冻结注入。 */
function allowedHosts(
  source,
  { HOLIDAY_PRIMARY_SOURCE, HOLIDAY_PRIMARY_HOSTS, HOLIDAY_BACKUP_HOST },
) {
  return source === HOLIDAY_PRIMARY_SOURCE ? HOLIDAY_PRIMARY_HOSTS : [HOLIDAY_BACKUP_HOST];
}

function checkSourceUrl(value, source, { redirected = false } = {}, deps) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    return { error: redirected ? 'blocked_redirect' : 'blocked_host' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !allowedHosts(source, deps).includes(host)
  ) {
    return { error: redirected ? 'blocked_redirect' : 'blocked_host' };
  }
  return { url: parsed, host };
}

function classifySafeUrlFailure(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns';
  return 'invalid_url';
}

async function readResponseLimited(response, HOLIDAY_MAX_BYTES) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > HOLIDAY_MAX_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    return { tooLarge: true, buffer: null };
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    return { tooLarge: buffer.length > HOLIDAY_MAX_BYTES, buffer };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > HOLIDAY_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, buffer: null };
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { tooLarge: false, buffer: Buffer.concat(chunks) };
}

function failure(
  code,
  { httpStatus = 0, host = '', durationMs = 0, bytes = 0, notPublished = false } = {},
) {
  return { ok: false, code, httpStatus, host, durationMs, bytes, notPublished };
}

function safeHostFromUrl(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

async function responseFailure(response, currentHost, started, code, options = {}) {
  if (response.body) await response.body.cancel().catch(() => {});
  return failure(code, {
    httpStatus: response.status,
    host: currentHost,
    durationMs: Date.now() - started,
    ...options,
  });
}

function documentFailure(response, currentHost, started, code, options = {}) {
  return failure(code, {
    httpStatus: response.status,
    host: currentHost,
    durationMs: Date.now() - started,
    ...options,
  });
}

function notModifiedResult(response, source, year, currentHost, started, cacheRow, deps) {
  return {
    ok: true,
    notModified: true,
    code: '',
    source,
    year,
    host: currentHost,
    records: [],
    papers: [],
    httpStatus: 304,
    durationMs: Date.now() - started,
    bytes: 0,
    etag: deps.truncateText(response.headers.get('etag') || cacheRow.etag, 200),
    lastModified: deps.truncateText(
      response.headers.get('last-modified') || cacheRow.last_modified,
      100,
    ),
  };
}

async function fetchOnce(current, currentHost, controller, timer, started, source, cacheRow, deps) {
  const conditionalHeaders = {};
  if (cacheRow && cacheRow.source === source) {
    if (cacheRow.etag) conditionalHeaders['if-none-match'] = cacheRow.etag;
    if (cacheRow.last_modified) {
      conditionalHeaders['if-modified-since'] = cacheRow.last_modified;
    }
  }
  try {
    const response = await fetch(current.href, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': deps.HOLIDAY_UA,
        accept: 'application/json',
        ...conditionalHeaders,
      },
      signal: controller.signal,
    });
    return { response };
  } catch (err) {
    clearTimeout(timer);
    const code = err?.name === 'AbortError' ? 'timeout' : 'connect';
    return { failure: failure(code, { host: currentHost, durationMs: Date.now() - started }) };
  } finally {
    clearTimeout(timer);
  }
}

async function followRedirect(response, redirect, current, currentHost, source, started, deps) {
  if (response.body) await response.body.cancel().catch(() => {});
  if (redirect >= deps.HOLIDAY_MAX_REDIRECTS) {
    return {
      error: failure('redirects', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
      }),
    };
  }
  const location = response.headers.get('location');
  if (!location) {
    return { error: await responseFailure(response, currentHost, started, 'blocked_redirect') };
  }
  let nextUrl;
  try {
    nextUrl = new URL(location, current).href;
  } catch {
    return { error: await responseFailure(response, currentHost, started, 'blocked_redirect') };
  }
  const checked = checkSourceUrl(nextUrl, source, { redirected: true }, deps);
  if (checked.error) {
    return { error: await responseFailure(response, currentHost, started, checked.error) };
  }
  try {
    const target = await deps.assertSafeUrl(checked.url.href, { allowPrivate: false });
    return { current: target, currentHost: checked.host };
  } catch (err) {
    return {
      error: failure(classifySafeUrlFailure(err), {
        httpStatus: response.status,
        host: checked.host,
        durationMs: Date.now() - started,
      }),
    };
  }
}

function successResult(response, document, source, year, currentHost, started, rawBytes, deps) {
  return {
    ok: true,
    code: '',
    source,
    year,
    host: currentHost,
    records: document.records,
    papers: document.papers,
    httpStatus: response.status,
    durationMs: Date.now() - started,
    bytes: rawBytes,
    etag: deps.truncateText(response.headers.get('etag'), 200),
    lastModified: deps.truncateText(response.headers.get('last-modified'), 100),
  };
}

async function handleNotModified(response, source, year, currentHost, started, cacheRow, deps) {
  if (response.body) await response.body.cancel().catch(() => {});
  if (!cacheRow || cacheRow.source !== source) {
    return responseFailure(response, currentHost, started, 'http_error', { httpStatus: 304 });
  }
  return notModifiedResult(response, source, year, currentHost, started, cacheRow, deps);
}

async function parseResponse(response, source, year, currentHost, started, deps) {
  const limited = await readResponseLimited(response, deps.HOLIDAY_MAX_BYTES);
  if (limited.tooLarge) {
    return documentFailure(response, currentHost, started, 'payload_too_large');
  }
  const rawBytes = limited.buffer.length;
  const rawText = limited.buffer.toString('utf8');
  if (!rawText.trim()) {
    return documentFailure(response, currentHost, started, 'not_published', {
      bytes: rawBytes,
      notPublished: true,
    });
  }
  let document;
  try {
    document = deps.validateFetchedDocument(source, rawText, year);
  } catch (err) {
    return documentFailure(
      response,
      currentHost,
      started,
      err.code === 'invalid_schema' ? 'invalid_schema' : 'invalid_json',
      { bytes: rawBytes },
    );
  }
  if (document.notPublished) {
    return documentFailure(response, currentHost, started, 'not_published', {
      bytes: rawBytes,
      notPublished: true,
    });
  }
  return successResult(response, document, source, year, currentHost, started, rawBytes, deps);
}

async function fetchFromTarget(target, source, year, { deadline, cacheRow = null }, deps, started) {
  let current = target;
  let currentHost = current.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  for (let redirect = 0; redirect <= deps.HOLIDAY_MAX_REDIRECTS; redirect += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return failure('timeout', { host: currentHost, durationMs: Date.now() - started });
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(deps.HOLIDAY_FETCH_TIMEOUT_MS, remaining),
    );
    const request = await fetchOnce(
      current,
      currentHost,
      controller,
      timer,
      started,
      source,
      cacheRow,
      deps,
    );
    if (request.failure) return request.failure;
    const { response } = request;
    if (response.status === 304) {
      return handleNotModified(response, source, year, currentHost, started, cacheRow, deps);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const followed = await followRedirect(
        response,
        redirect,
        current,
        currentHost,
        source,
        started,
        deps,
      );
      if (followed.error) return followed.error;
      current = followed.current;
      currentHost = followed.currentHost;
      continue;
    }
    if (response.status === 404) {
      return responseFailure(response, currentHost, started, 'not_published', {
        httpStatus: 404,
        notPublished: true,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      return responseFailure(response, currentHost, started, 'http_error');
    }
    return parseResponse(response, source, year, currentHost, started, deps);
  }
  return failure('redirects', { host: currentHost, durationMs: Date.now() - started });
}

export async function fetchHolidayDocument(source, url, year, options, deps) {
  const started = Date.now();
  let target;
  try {
    target = await deps.assertSafeUrl(url, { allowPrivate: false });
  } catch (err) {
    const code = classifySafeUrlFailure(err);
    return failure(code, { host: safeHostFromUrl(url), durationMs: Date.now() - started });
  }
  return fetchFromTarget(target, source, year, options, deps, started);
}
