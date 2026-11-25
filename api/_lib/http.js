// Minimal HTTPS client built on Node's core `https` module. The global
// fetch() only exists on Node 18+, and local dev may run an older Node.
const https = require('https');

// → { status, ok, text }. Rejects on network error or timeout.
function request(url, { method = 'GET', headers = {}, body, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (body != null) h['Content-Length'] = Buffer.byteLength(body);
    const req = https.request(url, { method, headers: h }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        text
      }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

module.exports = { request };
