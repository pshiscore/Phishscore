// ScannerPanel hand-off: opening Analyze Threat with text from the home-page
// search box runs the same extraction a direct paste does (/api/extract-email:
// sender + IPQS), exactly once, and an empty panel runs none.
//
// Renders the real component in jsdom. jsdom, @babel/core and
// babel-preset-react-app come with react-scripts; nothing new is installed.
// reCAPTCHA and fetch are stubbed; no request leaves the process.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

process.env.NODE_ENV = 'test';
process.env.BABEL_ENV = 'test';
process.env.REACT_APP_RECAPTCHA_SITE_KEY = 'test-site-key';

// ── DOM ──────────────────────────────────────────────────────────────────────
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const define = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
define('window', dom.window);
define('document', dom.window.document);
define('navigator', dom.window.navigator);
define('IS_REACT_ACT_ENVIRONMENT', true);

// ── Compile src/ (JSX + ES modules) on require ──────────────────────────────
const babel = require('@babel/core');
const SRC = path.join(__dirname, '..', 'src');
function compile(module, filename) {
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false,
    presets: [[require.resolve('babel-preset-react-app'), { runtime: 'automatic' }]],
  });
  module._compile(code, filename);
}
const loadJs = Module._extensions['.js'];
Module._extensions['.jsx'] = compile;
Module._extensions['.js'] = (m, f) => (f.startsWith(SRC) ? compile(m, f) : loadJs(m, f));
Module._extensions['.css'] = () => {};

const React = require('react');
const { createRoot } = require('react-dom/client');
const { ScannerPanel } = require('../src/components/SubmitModal.jsx');
const act = React.act;

const SCAM = 'From: PayPal Security <service@paypa1.com>\nSubject: Your account has been limited\n\nVerify at paypa1-secure.net/login now.';

function reply(data, ok = true, status) { return { ok, status: status || (ok ? 200 : 500), json: async () => data, text: async () => JSON.stringify(data) }; }

// extract: 'ok' | 'http-error' | 'throws'
function stubNetwork(t, extract = 'ok') {
  dom.window.grecaptcha = { ready: (cb) => cb(), execute: async () => 'tok' };
  t.mock.method(console, 'warn', () => {});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    url = String(url);
    calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    if (url === '/api/extract-email') {
      if (extract === 'throws') throw new Error('network down');
      if (extract === 'http-error') return reply({ error: 'service_unavailable' }, false, 503);
      return reply({ sender: 'service@paypa1.com', ipqs: { type: 'email', data: { fraud_score: 81, domain: 'paypa1.com' } } });
    }
    return reply({}, false, 404);
  });
  return { extractCalls: () => calls.filter(c => c.url === '/api/extract-email') };
}

async function mount(props) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (p) => act(async () => { root.render(React.createElement(React.StrictMode, null, React.createElement(ScannerPanel, { T: {}, ...p }))); });
  await render(props);
  await settle();
  return { host, root, rerender: render, unmount: () => act(() => root.unmount()) };
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });

const messageBox = (host) => host.querySelector('textarea[placeholder^="Paste the full suspicious message"]');
const senderInput = (host) => host.querySelector('input[placeholder^="e.g. scammer@gmail.com"]');

function typeInto(el, value) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}
function pasteInto(el, text) {
  const ev = new dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: () => text } });
  el.dispatchEvent(ev);
}

test('hand-off: exactly one extraction on mount (StrictMode), with the handed-over text; none on re-render or edit', async (t) => {
  const net = stubNetwork(t);
  const props = { initialText: SCAM, initialSource: 'service@paypa1.com', initialDeliveryChannel: 'email' };
  const view = await mount(props);
  assert.strictEqual(net.extractCalls().length, 1, 'one call despite StrictMode double-mount');
  assert.strictEqual(net.extractCalls()[0].body.rawText, SCAM);
  assert.strictEqual(net.extractCalls()[0].body.recaptchaToken, 'tok', 'same reCAPTCHA path as a paste');
  assert.match(view.host.textContent, /IPQS EMAIL 81\/100/, 'IPQS data shows up, as after a paste');
  assert.strictEqual(senderInput(view.host).value, 'service@paypa1.com');

  await view.rerender({ ...props, T: { text: '#000' } });
  await settle();
  assert.strictEqual(net.extractCalls().length, 1, 're-render does not extract again');

  await act(async () => { typeInto(messageBox(view.host), `${SCAM}\nedited`); });
  await settle();
  assert.strictEqual(net.extractCalls().length, 1, 'editing does not extract again');

  // From here on the normal paste behaviour applies.
  await act(async () => { pasteInto(messageBox(view.host), 'Another pasted message that is long enough'); });
  await settle();
  assert.strictEqual(net.extractCalls().length, 2, 'a later paste extracts as usual');
  await view.unmount();
});

test('opening Analyze Threat empty triggers no extraction', async (t) => {
  const net = stubNetwork(t);
  const view = await mount({});
  assert.strictEqual(net.extractCalls().length, 0);
  assert.strictEqual(messageBox(view.host).value, '');
  await view.unmount();
});

for (const failure of ['http-error', 'throws']) {
  test(`hand-off: a failed lookup (${failure}) leaves the panel working and the sender filled in`, async (t) => {
    const net = stubNetwork(t, failure);
    const view = await mount({ initialText: SCAM, initialSource: 'service@paypa1.com', initialDeliveryChannel: 'email' });
    assert.strictEqual(net.extractCalls().length, 1);
    assert.strictEqual(senderInput(view.host).value, 'service@paypa1.com');
    assert.strictEqual(messageBox(view.host).value, SCAM);
    assert.ok(!/AI EXTRACTING/.test(view.host.textContent), 'the extracting indicator is cleared');
    assert.ok(!/IPQS EMAIL/.test(view.host.textContent));
    await view.unmount();
  });
}
