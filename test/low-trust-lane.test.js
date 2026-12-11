// Low-trust lane: a reCAPTCHA token that Google accepted for the right action
// on our hostname, but that scored under 0.5, is let through on a small daily
// allowance (per IP and global) kept apart from the main ceilings. Every other
// verification failure still fails closed. The verifier is mocked; there is no
// production bypass.

const test = require('node:test');
const assert = require('node:assert');

process.env.REACT_APP_SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_KEY = 'service-key';
process.env.ANTHROPIC_API_KEY = 'anthropic-key';
process.env.COHERE_API_KEY = 'cohere-key';
process.env.RECAPTCHA_SECRET_KEY = 'secret';
process.env.INVESTIGATOR_CHAT_ENABLED = 'true';

const { CohereClient } = require('cohere-ai');
const LIMITS = require('../api/_utils/limits');
const rateLimit = require('../api/_utils/rateLimit');
const recaptcha = require('../api/_utils/recaptcha');

function res() { const r = { code: null, body: null, headers: {} }; r.status = c => { r.code = c; return r; }; r.json = b => { r.body = b; return r; }; r.setHeader = (k, v) => { r.headers[k] = v; }; return r; }
function reply(data, ok = true, status) { return { ok, status: status || (ok ? 200 : 500), json: async () => data, text: async () => JSON.stringify(data) }; }

const ROUTES = [
  { name: 'analyze', route: 'analyze', handler: require('../api/analyze'), lane: LIMITS.lowTrust.analyze, main: LIMITS.analyze, body: { text: 'Your parcel is held', category: 'other', visibility: 'private', deliveryChannel: 'sms', dryRun: true } },
  { name: 'quick-scan', route: 'quick-scan', handler: require('../api/quick-scan'), lane: LIMITS.lowTrust.quickScan, main: LIMITS.quickScan, body: { input: 'is this a scam?' } },
  { name: 'extract-email', route: 'extract-email', handler: require('../api/extract-email'), lane: LIMITS.lowTrust.extractEmail, main: LIMITS.extractEmail, body: { rawText: 'From: a@b.example\n\nhi' } },
];

function stubPaid(t) {
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {});
  const paid = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    url = String(url);
    if (url.includes('api.anthropic.com')) {
      paid.push(url);
      const max = JSON.parse(opts.body).max_tokens;
      const text = max === 512 ? '{"sender":"","subject":"","body":"hi"}' : '{"score":10,"category":"other","tags":[],"summary":"s"}';
      return reply({ content: [{ type: 'text', text }], usage: {} });
    }
    if (url.includes('/rest/v1/quick_scans')) return reply([{ id: 'scan' }], true, 201);
    return reply([]);
  });
  t.mock.method(CohereClient.prototype, 'chat', async () => { paid.push('cohere'); return { text: 'a', citations: [] }; });
  return paid;
}
function verifier(t, result) {
  const seen = [];
  t.mock.method(recaptcha, 'verifyRecaptcha', async (token, opts) => { seen.push(opts.action); return typeof result === 'function' ? result() : result; });
  return seen;
}
const LOW = { ok: false, reason: 'low_score', score: 0.1 };
const call = async (r, ip, token = 'tok') => { const out = res(); await r.handler({ method: 'POST', headers: { 'x-forwarded-for': ip }, body: { ...r.body, recaptchaToken: token } }, out); return out; };
const peek = async (who, route) => (await rateLimit.getRateLimitStore().hit(`${route}:${who}`, 1e9, 86400)).count - 1;

for (const r of ROUTES) {
  test(`${r.name}: a low score is admitted on the lane, up to ${r.lane.perIpDay} per IP per day, then a clear 403`, async (t) => {
    rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
    verifier(t, LOW);
    const paid = stubPaid(t);
    for (let i = 0; i < r.lane.perIpDay; i++) {
      const out = await call(r, '10.70.0.1');
      assert.notStrictEqual(out.code, 403, `attempt ${i + 1} should be admitted: ${JSON.stringify(out.body)}`);
    }
    const before = paid.length;
    const out = await call(r, '10.70.0.1');
    assert.strictEqual(out.code, 403);
    assert.strictEqual(out.body.error, 'verification_failed');
    assert.strictEqual(out.body.reason, 'low_score');
    assert.match(out.body.message, /VPN|Private Relay/);
    assert.strictEqual(paid.length, before, 'no paid call once the lane is spent');
    // Another IP still has its own allowance.
    assert.notStrictEqual((await call(r, '10.70.0.2')).code, 403);
  });

  test(`${r.name}: the lane's global allowance of ${r.lane.globalDay} stops low scores from every IP`, async (t) => {
    rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
    verifier(t, LOW);
    const paid = stubPaid(t);
    for (let i = 0; i < r.lane.globalDay; i++) await rateLimit.checkRateLimit('all', r.lane.globalDay, 86400, `${r.route}:low-trust-global-day`);
    const out = await call(r, '10.71.0.1');
    assert.strictEqual(out.code, 403);
    assert.strictEqual(out.body.reason, 'low_score');
    assert.strictEqual(paid.length, 0);
  });

  test(`${r.name}: a spent lane does not affect verified visitors`, async (t) => {
    rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
    for (let i = 0; i < r.lane.globalDay; i++) await rateLimit.checkRateLimit('all', r.lane.globalDay, 86400, `${r.route}:low-trust-global-day`);
    verifier(t, { ok: true, score: 0.9 });
    stubPaid(t);
    assert.notStrictEqual((await call(r, '10.72.0.1')).code, 403);
    assert.strictEqual(await peek('all', `${r.route}:global-day`), 1, 'verified request counted once on the main ceiling');
  });

  for (const reason of ['missing_token', 'invalid', 'action_mismatch', 'hostname_mismatch']) {
    test(`${r.name}: ${reason} is still refused and never touches the lane`, async (t) => {
      rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
      verifier(t, { ok: false, reason });
      const paid = stubPaid(t);
      const out = await call(r, '10.73.0.1');
      assert.strictEqual(out.code, 403);
      assert.strictEqual(out.body.reason, reason);
      assert.doesNotMatch(out.body.message, /allowance/);
      assert.strictEqual(paid.length, 0);
      assert.strictEqual(await peek('10.73.0.1', `${r.route}:low-trust-day`), 0);
      assert.strictEqual(await peek('all', `${r.route}:low-trust-global-day`), 0);
    });
  }

  for (const reason of ['not_configured', 'unavailable']) {
    test(`${r.name}: ${reason} is still a 503`, async (t) => {
      rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
      verifier(t, { ok: false, reason });
      const paid = stubPaid(t);
      const out = await call(r, '10.74.0.1');
      assert.strictEqual(out.code, 503);
      assert.strictEqual(paid.length, 0);
    });
  }

  test(`${r.name}: lane store down → 503 (fails closed), no paid call`, async (t) => {
    const mem = rateLimit.createMemoryStore();
    rateLimit.setRateLimitStore({ name: 'flaky', hit: async (bucket, ...a) => { if (bucket.includes('low-trust')) throw new Error('down'); return mem.hit(bucket, ...a); } });
    t.after(() => rateLimit.setRateLimitStore(rateLimit.createMemoryStore()));
    verifier(t, LOW);
    const paid = stubPaid(t);
    const out = await call(r, '10.75.0.1');
    assert.strictEqual(out.code, 503);
    assert.strictEqual(paid.length, 0);
  });
}

test('analyze: an admitted low-score request reaches the model and counts on the main ceiling too', async (t) => {
  rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
  verifier(t, LOW);
  stubPaid(t);
  const out = await call(ROUTES[0], '10.76.0.1');
  assert.strictEqual(out.code, 200, JSON.stringify(out.body));
  assert.strictEqual(await peek('all', 'analyze:global-day'), 1);
  assert.strictEqual(await peek('10.76.0.1', 'analyze:low-trust-day'), 1);
});

test('investigator-chat (parked) has no lane: a low score is refused', async (t) => {
  rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
  verifier(t, LOW);
  const paid = stubPaid(t);
  const out = await call({ handler: require('../api/investigator-chat'), body: { message: 'what is trending?' } }, '10.77.0.1');
  assert.strictEqual(out.code, 403);
  assert.strictEqual(paid.length, 0);
});

test('submit-feedback: a low score is admitted on the feedback lane', async (t) => {
  rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
  verifier(t, LOW);
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => ((opts.method || 'GET') === 'GET' ? reply([{ id: 'x' }]) : reply(null, true, 204)));
  const out = res();
  await require('../api/submit-feedback')({ method: 'POST', headers: { 'x-forwarded-for': '10.78.0.1' }, body: { caseId: '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', is_accurate: true, recaptchaToken: 'tok' } }, out);
  assert.strictEqual(out.code, 200, JSON.stringify(out.body));
  assert.strictEqual(await peek('10.78.0.1', 'submit-feedback:low-trust-day'), 1);
});
