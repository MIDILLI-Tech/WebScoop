/**
 * Offline bridge for captured XHR/fetch responses.
 *
 * Saved pages are opened via file://, where the original API requests would
 * fail. This injects a tiny script into the rendered page that answers
 * matching fetch()/XMLHttpRequest GET calls from the snapshots captured while
 * the page was rendered, without touching unmatched requests.
 */

export interface AjaxBridgeEntry {
  url: string
  status: number
  contentType: string
  body: string
}

/** Build the bridge script for one page. Returns '' when there is nothing to bind. */
export function buildAjaxBridgeScript(entries: AjaxBridgeEntry[], pageUrl = ''): string {
  const snapshots: Record<string, { status: number; contentType: string; body: string }> = {}

  const addKey = (key: string, value: { status: number; contentType: string; body: string }): void => {
    if (key && !Object.prototype.hasOwnProperty.call(snapshots, key)) {
      snapshots[key] = value
    }
  }

  for (const entry of entries) {
    if (!entry || typeof entry.url !== 'string' || !entry.url) continue
    const record = {
      status: entry.status || 200,
      contentType: entry.contentType || 'application/octet-stream',
      body: entry.body ?? ''
    }
    addKey(entry.url, record)
    try {
      const parsed = new URL(entry.url)
      // On file:// pages the origin is useless, so match by path + query.
      addKey(parsed.pathname + parsed.search, record)
    } catch {
      /* ignore unparseable URLs */
    }
  }

  if (Object.keys(snapshots).length === 0) return ''

  // Escape characters that could close the inline <script> tag or break JS.
  const json = JSON.stringify(snapshots)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

  return `(function () {
  var snapshots = ${json};
  var pageUrl = ${JSON.stringify(pageUrl).replace(/</g, '\\u003c')};
  if (!window || !snapshots) return;
  window.__webscoopAjaxBridge = snapshots;
  function stripHash(value) {
    var i = value.indexOf('#');
    return i >= 0 ? value.slice(0, i) : value;
  }
  function lookup(rawUrl) {
    if (rawUrl === null || rawUrl === undefined) return null;
    var url = String(rawUrl);
    if (url.indexOf('data:') === 0 || url.indexOf('blob:') === 0) return null;
    var clean = stripHash(url);
    if (Object.prototype.hasOwnProperty.call(snapshots, clean)) return snapshots[clean];
    var parsed;
    try { parsed = new URL(clean, window.location.href); } catch (e) { return null; }
    var key = parsed.pathname + parsed.search;
    if (Object.prototype.hasOwnProperty.call(snapshots, key)) return snapshots[key];
    if (Object.prototype.hasOwnProperty.call(snapshots, parsed.href)) return snapshots[parsed.href];
    // "data.json" is relative to the original page, not to the saved file.
    try { parsed = new URL(clean, pageUrl); } catch (e) { return null; }
    if (Object.prototype.hasOwnProperty.call(snapshots, parsed.href)) return snapshots[parsed.href];
    return null;
  }
  var originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (input, init) {
      var rawUrl = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : input);
      var method = (init && init.method) || (input && input.method) || 'GET';
      var hit = String(method).toUpperCase() === 'GET' ? lookup(rawUrl) : null;
      if (hit) {
        return Promise.resolve(new Response(hit.body, {
          status: hit.status || 200,
          headers: { 'content-type': hit.contentType || 'application/octet-stream' }
        }));
      }
      return originalFetch.apply(this, arguments);
    };
  }
  function parseDocument(hit) {
    if (typeof window.DOMParser !== 'function') return null;
    var type = String(hit.contentType || '');
    if (!/html|xml/i.test(type)) return null;
    var isHtml = /html/i.test(type) && !/xhtml/i.test(type);
    return new window.DOMParser().parseFromString(hit.body, isHtml ? 'text/html' : 'application/xml');
  }
  var ANSWER = ['readyState', 'status', 'statusText', 'responseText', 'response', 'responseXML'];
  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    var originalOpen = XHR.prototype.open;
    var originalSend = XHR.prototype.send;
    var originalAbort = XHR.prototype.abort;
    var originalGetHeader = XHR.prototype.getResponseHeader;
    var originalGetAllHeaders = XHR.prototype.getAllResponseHeaders;
    function cancelPending(xhr) {
      if (xhr.__webscoopTimer !== null && xhr.__webscoopTimer !== undefined) {
        clearTimeout(xhr.__webscoopTimer);
        xhr.__webscoopTimer = null;
      }
      xhr.__webscoopPending = null;
    }
    XHR.prototype.open = function (method, url, async) {
      // The same object may be used for another request
      cancelPending(this);
      if (this.__webscoopHit) for (var i = 0; i < ANSWER.length; i++) delete this[ANSWER[i]];
      this.__webscoopSync = async === false;
      this.__webscoopMethod = method;
      this.__webscoopUrl = url;
      this.__webscoopHit = null;
      return originalOpen.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      var method = String(this.__webscoopMethod || 'GET').toUpperCase();
      var hit = method === 'GET' ? lookup(this.__webscoopUrl) : null;
      if (!hit) return originalSend.apply(this, arguments);
      cancelPending(this);
      this.__webscoopHit = hit;
      var xhr = this;
      var pending = {};
      this.__webscoopPending = pending;
      function answer() {
        xhr.__webscoopTimer = null;
        if (xhr.__webscoopPending !== pending || xhr.__webscoopHit !== hit) return;
        xhr.__webscoopPending = null;
        var response = hit.body;
        var xml = null;
        if (xhr.responseType === 'document' || (!xhr.responseType && /xml/i.test(hit.contentType))) {
          xml = parseDocument(hit);
        }
        if (xhr.responseType === 'json') {
          try { response = JSON.parse(hit.body); } catch (e) { response = null; }
        } else if (xhr.responseType === 'document') {
          response = xml;
        } else if (xhr.responseType === 'arraybuffer') {
          response = new TextEncoder().encode(hit.body).buffer;
        } else if (xhr.responseType === 'blob') {
          response = new Blob([hit.body], { type: hit.contentType || '' });
        }
        try {
          Object.defineProperty(xhr, 'readyState', { configurable: true, value: 4 });
          Object.defineProperty(xhr, 'status', { configurable: true, value: hit.status || 200 });
          Object.defineProperty(xhr, 'statusText', { configurable: true, value: 'OK' });
          Object.defineProperty(xhr, 'responseText', { configurable: true, value: hit.body });
          Object.defineProperty(xhr, 'response', { configurable: true, value: response });
          Object.defineProperty(xhr, 'responseXML', { configurable: true, value: xml });
        } catch (e) {}
        xhr.dispatchEvent(new Event('readystatechange'));
        xhr.dispatchEvent(new Event('load'));
        xhr.dispatchEvent(new Event('loadend'));
      }
      // open(method, url, false): the page reads the answer right after send()
      if (this.__webscoopSync) answer();
      else this.__webscoopTimer = setTimeout(answer, 0);
    };
    XHR.prototype.abort = function () {
      cancelPending(this);
      if (this.__webscoopHit) {
        for (var i = 0; i < ANSWER.length; i++) delete this[ANSWER[i]];
        this.__webscoopHit = null;
      }
      if (typeof originalAbort === 'function') return originalAbort.apply(this, arguments);
    };
    XHR.prototype.getResponseHeader = function (name) {
      if (this.__webscoopHit && String(name).toLowerCase() === 'content-type') {
        return this.__webscoopHit.contentType || null;
      }
      return originalGetHeader.apply(this, arguments);
    };
    // jQuery reads the type from here to know that an answer is JSON
    XHR.prototype.getAllResponseHeaders = function () {
      if (this.__webscoopHit) return 'content-type: ' + this.__webscoopHit.contentType + '\\r\\n';
      return originalGetAllHeaders.apply(this, arguments);
    };
  }
})();`
}

/** Insert the bridge script at the top of the saved HTML's <head>. */
export function injectAjaxBridge(html: string, entries: AjaxBridgeEntry[], pageUrl = ''): string {
  const script = buildAjaxBridgeScript(entries, pageUrl)
  if (!script) return html

  const tag = `<script id="__webscoop_ajax_bridge">${script}</script>`
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html)
  if (headMatch) {
    const pos = headMatch.index + headMatch[0].length
    return html.slice(0, pos) + tag + html.slice(pos)
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  const pos = doctype ? doctype[0].length : 0
  return html.slice(0, pos) + tag + html.slice(pos)
}
