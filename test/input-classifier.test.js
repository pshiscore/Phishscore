// src/utils/inputClassifier.js: input types (shared with /api/quick-scan),
// entity extraction, routing between Quick Scan and Analyze Threat, and the
// prefill handed to Analyze Threat.

const test = require('node:test');
const assert = require('node:assert');

process.env.REACT_APP_SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_KEY = 'service-key';
process.env.ANTHROPIC_API_KEY = 'anthropic-key';
process.env.RECAPTCHA_SECRET_KEY = 'secret';
process.env.IPQS_API_KEY = 'ipqs-key';

const {
  detectInputType, extractEntities, classifyForRouting, buildAnalyzePrefill,
  QUICK_MAX_CHARS, QUICK_SCAN_MAX_CHARS,
} = require('../src/utils/inputClassifier');

const SCAM_EMAIL = [
  'From: PayPal Security <service@paypa1.com>',
  'Subject: Your account has been limited',
  '',
  'Dear customer,',
  'We noticed unusual activity. Verify your identity at paypa1-secure.net/login',
  'or call +1 (800) 555-0199 within 24 hours to avoid suspension.',
].join('\n');

// ── detectInputType ──────────────────────────────────────────────────────────

for (const [input, type] of [
  ['support@paypa1.com', 'email'],
  ['+1 (479) 555-0123', 'phone'],
  ['479.555.0123', 'phone'],
  ['+91 98765 43210', 'phone'],
  ['https://paypa1-secure.net/login', 'url'],
  ['http://example.com', 'url'],
  ['amaz0n-help.com', 'url'],
  ['www.paypa1-secure.net/login', 'url'],
  ['is 800-555-0199 legit?', 'text'],
  ['hello', 'text'],
  ['', 'text'],
]) {
  test(`detectInputType(${JSON.stringify(input)}) → ${type}`, () => assert.strictEqual(detectInputType(input), type));
}

test('detectInputType trims and tolerates non-strings', () => {
  assert.strictEqual(detectInputType('  support@paypa1.com \n'), 'email');
  assert.strictEqual(detectInputType(undefined), 'text');
});

// ── File names are not links ────────────────────────────────────────────────

for (const [input, type] of [
  ['invoice.pdf', 'text'],
  ['Scan_2026.JPG', 'text'],
  ['report.pdf.exe', 'text'],
  ['PHOTO.HEIC', 'text'],
  ['invoice.zip', 'url'],
  ['promo.mov', 'url'],
  ['docs.google.com', 'url'],
  ['example.com/invoice.pdf', 'url'],
]) {
  test(`file names: ${input} → ${type}`, () => assert.strictEqual(detectInputType(input), type));
}

test('file names: a file name alone is labelled Message and routed as a short question', () => {
  const r = classifyForRouting('invoice.pdf');
  assert.deepStrictEqual([r.type, r.route, r.reason, r.entities.urls], ['text', 'quick', 'short_question', []]);
});

test('file names: not extracted as links from text, but .zip and scheme URLs are', () => {
  assert.deepStrictEqual(extractEntities('see invoice.pdf and report.pdf.exe').urls, []);
  assert.deepStrictEqual(extractEntities('open invoice.zip or https://cdn.example/file.pdf').urls, ['invoice.zip', 'https://cdn.example/file.pdf']);
});

test('file names: the list leaves out zip and mov (real web address endings)', () => {
  const { NOT_WEB_ENDINGS } = require('../src/utils/inputClassifier');
  for (const e of ['zip', 'mov']) assert.ok(!NOT_WEB_ENDINGS.includes(e), e);
});

// ── extractEntities ──────────────────────────────────────────────────────────

test('extracts emails, phones and links from a pasted email, without counting the email domain as a link', () => {
  assert.deepStrictEqual(extractEntities(SCAM_EMAIL), {
    emails: ['service@paypa1.com'],
    phones: ['+1 (800) 555-0199'],
    urls: ['paypa1-secure.net/login'],
  });
});

test('deduplicates: emails by case, phones by digits, links by case', () => {
  const out = extractEntities('A@B.com a@b.com call 479-555-0123 or (479) 555 0123, see Evil.example and evil.example.');
  assert.deepStrictEqual(out.emails, ['A@B.com']);
  assert.strictEqual(out.phones.length, 1);
  assert.deepStrictEqual(out.urls, ['Evil.example']);
});

test('dates and short numbers are not phones; digits inside links are not phones', () => {
  assert.deepStrictEqual(extractEntities('meeting on 2026-12-11, ref 12345').phones, []);
  assert.deepStrictEqual(extractEntities('https://x.example/track/4795550123999').phones, []);
});

// ── classifyForRouting ───────────────────────────────────────────────────────

const route = (s) => classifyForRouting(s).route;
const reason = (s) => classifyForRouting(s).reason;

test('empty and whitespace-only → empty', () => {
  for (const s of ['', '   ', '\n\t', undefined]) assert.strictEqual(route(s), 'empty');
});

test('a single entity on its own → quick', () => {
  for (const s of ['support@paypa1.com', '+1 (479) 555-0123', '479.555.0123', '+91 98765 43210', 'https://paypa1-secure.net', 'amaz0n-help.com']) {
    assert.deepStrictEqual([route(s), reason(s)], ['quick', 'single_entity'], s);
  }
});

test('a long single link stays quick (tracking links), up to the Quick Scan limit', () => {
  const url = `https://t.example/c/${'a'.repeat(400)}`;
  assert.ok(url.length > QUICK_MAX_CHARS);
  assert.strictEqual(route(url), 'quick');
});

test('a short single-line question with one entity → quick', () => {
  const r = classifyForRouting('is 800-555-0199 legit?');
  assert.deepStrictEqual([r.type, r.route, r.reason], ['text', 'quick', 'short_question']);
  assert.deepStrictEqual(r.entities.phones, ['800-555-0199']);
});

test('a pasted multi-line email with From/Subject → suggest-analyze', () => {
  assert.deepStrictEqual([route(SCAM_EMAIL), reason(SCAM_EMAIL)], ['suggest-analyze', 'multi_line']);
});

test('text with two distinct entities → suggest-analyze', () => {
  const s = 'email me at a@b.com or visit evil.example';
  assert.deepStrictEqual([route(s), reason(s)], ['suggest-analyze', 'multiple_entities']);
});

test('single-line text that reads like a message → suggest-analyze', () => {
  assert.strictEqual(reason('Subject: your parcel is held'), 'message_like');
  assert.strictEqual(reason('Dear user, verify now'), 'message_like');
  assert.strictEqual(reason('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen'), 'message_like');
});

test('single-line text over the length threshold → suggest-analyze', () => {
  assert.strictEqual(reason(`is this ok ${'x'.repeat(QUICK_MAX_CHARS)}`), 'long');
});

test(`${QUICK_SCAN_MAX_CHARS + 1}+ characters → analyze-only, even for one link`, () => {
  assert.deepStrictEqual([route('x'.repeat(QUICK_SCAN_MAX_CHARS + 1)), reason('x'.repeat(QUICK_SCAN_MAX_CHARS + 1))], ['analyze-only', 'too_long']);
  assert.strictEqual(route(`https://t.example/${'a'.repeat(QUICK_SCAN_MAX_CHARS)}`), 'analyze-only');
  assert.notStrictEqual(route('x'.repeat(QUICK_SCAN_MAX_CHARS)), 'analyze-only');
});

// ── buildAnalyzePrefill ──────────────────────────────────────────────────────

test('prefill: pasted email → full text, sender email, channel email', () => {
  assert.deepStrictEqual(buildAnalyzePrefill(SCAM_EMAIL), { text: SCAM_EMAIL, source: 'service@paypa1.com', deliveryChannel: 'email' });
});

test('prefill: text with only a phone → sender phone, channel sms', () => {
  const s = 'Your parcel is held.\nCall (479) 555-0123 to reschedule.';
  assert.deepStrictEqual(buildAnalyzePrefill(s), { text: s, source: '(479) 555-0123', deliveryChannel: 'sms' });
});

test('prefill: From/Subject headers mean email even without an address', () => {
  assert.strictEqual(buildAnalyzePrefill('Subject: urgent\n\ncall 479-555-0123').deliveryChannel, 'email');
});

test('prefill: no entities → empty sender, channel other; empty box → empty prefill', () => {
  assert.deepStrictEqual(buildAnalyzePrefill('You won a prize!\nReply YES'), { text: 'You won a prize!\nReply YES', source: '', deliveryChannel: 'other' });
  assert.deepStrictEqual(buildAnalyzePrefill(''), { text: '', source: '', deliveryChannel: 'other' });
});

// ── /api/quick-scan uses the shared detector ────────────────────────────────

const rateLimit = require('../api/_utils/rateLimit');
const recaptcha = require('../api/_utils/recaptcha');
const quickScan = require('../api/quick-scan');

function reply(data, ok = true, status) { return { ok, status: status || (ok ? 200 : 500), json: async () => data, text: async () => JSON.stringify(data) }; }
function res() { const r = { code: null, body: null, headers: {} }; r.status = c => { r.code = c; return r; }; r.json = b => { r.body = b; return r; }; r.setHeader = (k, v) => { r.headers[k] = v; }; return r; }

async function scan(t, input) {
  rateLimit.setRateLimitStore(rateLimit.createMemoryStore());
  t.mock.method(recaptcha, 'verifyRecaptcha', async () => ({ ok: true }));
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'error', () => {});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    url = String(url); calls.push({ url, body: opts.body });
    if (url.includes('ipqualityscore.com')) return reply({ success: true, risk_score: 10, domain: 'amaz0n-help.com' });
    if (url.includes('api.anthropic.com')) return reply({ content: [{ type: 'text', text: '{"score":10,"category":"other","tags":[],"summary":"s"}' }], usage: {} });
    if (url.includes('/rest/v1/quick_scans')) return reply([{ id: 'scan' }], true, 201);
    return reply({}, false, 404); // RDAP / WHOIS: unknown age
  });
  const out = res();
  await quickScan({ method: 'POST', headers: { 'x-forwarded-for': '10.90.0.1' }, body: { input, recaptchaToken: 'tok' } }, out);
  return { out, calls };
}

test('quick-scan: a bare domain is stored as url and looked up in IPQS with https://', async (t) => {
  const { out, calls } = await scan(t, 'amaz0n-help.com');
  assert.strictEqual(out.code, 200, JSON.stringify(out.body));
  const ipqs = calls.find(c => c.url.includes('ipqualityscore.com'));
  assert.ok(ipqs.url.includes('/url/') && ipqs.url.endsWith(encodeURIComponent('https://amaz0n-help.com')), ipqs.url);
  const insert = JSON.parse(calls.find(c => c.url.includes('/rest/v1/quick_scans')).body);
  assert.strictEqual(insert.input_type, 'url');
  assert.strictEqual(insert.raw_input, 'amaz0n-help.com', 'stored input is unchanged');
});

test('quick-scan: a www. link is looked up exactly as before (no scheme added)', async (t) => {
  const { calls } = await scan(t, 'www.paypa1-secure.net/login');
  const ipqs = calls.find(c => c.url.includes('ipqualityscore.com'));
  assert.ok(ipqs.url.endsWith(encodeURIComponent('www.paypa1-secure.net/login')), ipqs.url);
});

test(`quick-scan: still refuses more than ${QUICK_SCAN_MAX_CHARS} characters`, async (t) => {
  const { out, calls } = await scan(t, 'x'.repeat(QUICK_SCAN_MAX_CHARS + 1));
  assert.strictEqual(out.code, 400);
  assert.ok(!calls.some(c => c.url.includes('anthropic')));
});
