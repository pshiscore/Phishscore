// Shared input classifier for the home-page search box and /api/quick-scan.
//
// detectInputType() is what the server stores as quick_scans.input_type, and
// classifyForRouting() is what the hero box uses to decide whether to offer
// Analyze Threat instead. Keeping both here means the box and the server never
// disagree about what an input is.
//
// CommonJS, like src/score-bands.js: api/ is CommonJS, and CRA's webpack can
// import it from src/.

// ── Tunable thresholds ────────────────────────────────────────────────────────
const QUICK_MAX_CHARS = 120;        // a single-line question longer than this suggests Analyze
const MESSAGE_MIN_WORDS = 15;       // this many words or more reads as a message body
const QUICK_SCAN_MAX_CHARS = 2000;  // /api/quick-scan refuses anything longer
const PHONE_MIN_DIGITS = 10;        // same digit range as the IPQS router in lib/ipqs.js
const PHONE_MAX_DIGITS = 15;

// File endings that are not website addresses: "invoice.pdf" is a file name,
// not a link. Deliberately NOT here: zip, mov, or any ending that is also a
// real web address ending; scammers register .zip and .mov domains precisely
// because they look like files, so "invoice.zip" must stay a Link.
const NOT_WEB_ENDINGS = [
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'txt', 'rtf',
  'jpg', 'jpeg', 'png', 'gif', 'heic', 'webp', 'mp3', 'mp4', 'wav', 'exe', 'dmg', 'apk',
];

// ── Patterns ──────────────────────────────────────────────────────────────────
// A host with at least one dot and an alphabetic TLD, optional port and path:
// amaz0n-help.com, www.paypa1-secure.net/login, sub.example.co.uk:8080/?a=b
const HOST = '(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,24}';
const BARE_URL_RE = new RegExp(`^(?:www\\.)?${HOST}(?::\\d{2,5})?(?:[/?#]\\S*)?$`, 'i');
const EMAIL_G = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const URL_G = new RegExp(`(?:https?://[^\\s<>"']+|\\b(?:www\\.)?${HOST}(?::\\d{2,5})?(?:[/?#][^\\s<>"']*)?)`, 'gi');
const PHONE_G = /(?:\+|\()?\d[\d \t().-]{6,}\d/g;
const TRAILING_PUNCT = /[.,;:!?)\]}'"]+$/;
const MESSAGE_START_RE = /^(?:(?:from|subject)\s*:|dear\b)/i;
const EMAIL_HEADER_RE = /^(?:from|subject|to|reply-to)\s*:/im;

// True when the host part of a scheme-less address ends in a file ending:
// invoice.pdf, report.pdf.exe, Scan_2026.JPG. example.com/invoice.pdf is a link.
function isFileName(address) {
  const host = String(address).split(/[/?#:]/)[0];
  return NOT_WEB_ENDINGS.includes(host.slice(host.lastIndexOf('.') + 1).toLowerCase());
}

const TYPE_LABELS = { email: 'Email address', phone: 'Phone number', url: 'Link', text: 'Message' };

// Same results as the original detector in api/quick-scan.js (email, then a
// scheme URL, then phone), plus bare domains as 'url' unless they are file names.
function detectInputType(input) {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (trimmed.includes('@') && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return 'email';
  if (/^https?:\/\//i.test(trimmed)) return 'url';
  if (/^[+\d][\d\s\-().]{6,}[\d]$/.test(trimmed.replace(/\s+/g, ' '))) return 'phone';
  if (BARE_URL_RE.test(trimmed) && !isFileName(trimmed)) return 'url';
  return 'text';
}

function dedupe(values, keyOf) {
  const seen = new Set();
  return values.filter(v => { const k = keyOf(v); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Emails are taken first and blanked out so their domains are not also counted
// as links; links are blanked before phones so digits in a URL are not a phone.
function extractEntities(input) {
  let rest = typeof input === 'string' ? input : '';
  const emails = dedupe(rest.match(EMAIL_G) || [], e => e.toLowerCase());
  rest = rest.replace(EMAIL_G, ' ');
  const urls = dedupe(
    (rest.match(URL_G) || [])
      .map(u => u.replace(TRAILING_PUNCT, ''))
      .filter(u => /^https?:\/\//i.test(u) || !isFileName(u)),
    u => u.toLowerCase(),
  );
  rest = rest.replace(URL_G, ' ');
  const phones = dedupe(
    (rest.match(PHONE_G) || [])
      .map(p => p.trim())
      .filter(p => { const n = p.replace(/\D/g, '').length; return n >= PHONE_MIN_DIGITS && n <= PHONE_MAX_DIGITS; }),
    p => p.replace(/\D/g, ''),
  );
  return { emails, phones, urls };
}

// route: 'empty' | 'quick' | 'suggest-analyze' | 'analyze-only'
function classifyForRouting(input) {
  const raw = typeof input === 'string' ? input : '';
  const trimmed = raw.trim();
  const type = detectInputType(trimmed);
  const entities = extractEntities(trimmed);
  const result = (route, reason) => ({ type, route, reason, entities });

  if (!trimmed) return result('empty', 'empty');
  if (trimmed.length > QUICK_SCAN_MAX_CHARS) return result('analyze-only', 'too_long');

  // One entity on its own stays a Quick Scan at any length (long tracking links).
  const singleLine = !/\n/.test(trimmed);
  const singleEntity = type !== 'text' && singleLine && (type === 'phone' || !/\s/.test(trimmed));
  if (singleEntity) return result('quick', 'single_entity');

  const distinct = entities.emails.length + entities.phones.length + entities.urls.length;
  const words = trimmed.split(/\s+/).length;
  if (!singleLine) return result('suggest-analyze', 'multi_line');
  if (trimmed.length > QUICK_MAX_CHARS) return result('suggest-analyze', 'long');
  if (distinct >= 2) return result('suggest-analyze', 'multiple_entities');
  if (MESSAGE_START_RE.test(trimmed) || words >= MESSAGE_MIN_WORDS) return result('suggest-analyze', 'message_like');
  return result('quick', 'short_question');
}

// What Analyze Threat is opened with when the user hands the box over.
function buildAnalyzePrefill(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  const { emails, phones } = extractEntities(text);
  const source = emails[0] || phones[0] || '';
  let deliveryChannel = 'other';
  if (EMAIL_HEADER_RE.test(text) || emails[0]) deliveryChannel = 'email';
  else if (phones[0]) deliveryChannel = 'sms';
  return { text, source, deliveryChannel };
}

module.exports = {
  QUICK_MAX_CHARS, MESSAGE_MIN_WORDS, QUICK_SCAN_MAX_CHARS, PHONE_MIN_DIGITS, PHONE_MAX_DIGITS, NOT_WEB_ENDINGS,
  TYPE_LABELS, detectInputType, extractEntities, classifyForRouting, buildAnalyzePrefill,
};
