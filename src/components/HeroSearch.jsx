import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import '../styles/hero-search.css';
import { getRecaptchaToken } from "../recaptcha";
import { getScoreColor, getScoreLabel } from '../score-bands';
import useAsyncStatus from '../hooks/useAsyncStatus';
import { classifyForRouting, buildAnalyzePrefill, TYPE_LABELS, QUICK_SCAN_MAX_CHARS } from '../utils/inputClassifier';

// Home-page hero: the Quick Scan box, always visible. When the input looks like
// a whole message it suggests Analyze Threat and hands the text over on click.

// Bands come from src/score-bands.js so the label the user sees and the scale the
// model is given can never drift apart again.
const SCORE_COLOR = getScoreColor;
const SCORE_LABEL = getScoreLabel;

const DEFAULT_PLACEHOLDER = 'Phone number, email address, or link…';
const EXAMPLES = [
  { label: 'URL / Link', placeholder: 'e.g. amaz0n-help.com/verify' },
  { label: 'Email', placeholder: 'e.g. support@paypa1.com' },
  { label: 'Phone', placeholder: 'e.g. +1 (479) 555-0123' },
  { label: 'SMS', placeholder: 'Paste the text message you received' },
];
const TYPE_COLORS = { email: '#5b6cf8', phone: '#d97706', url: '#38bdf8', text: '#818cf8' };

// Textarea sizing: must match .hero-search-input in hero-search.css.
const LINE_HEIGHT = 24;
const VERTICAL_PADDING = 28;
const MAX_ROWS = 6;

// ── Tag explanation definitions ───────────────────────────────────────────────

const TAG_EXPLANATIONS = {
  compromised_email: {
    header: "Low Risk, but Data Exposed",
    body: "This email address has a low fraud score, meaning it isn't a known spammer. However, it was found in a known public data breach.",
    subhead: "Next Steps:",
    bullets: [
      "If this is your email: Check haveibeenpwned.com to see where your data leaked, and change your passwords.",
      "If you received an email from them: Proceed with normal caution. Their account might be hijacked by a scammer using their leaked password.",
    ],
  },
  recent_abuse: {
    header: "Recently Flagged for Abuse",
    body: "This contact was reported for abusive behavior recently. It may be actively used in spam or scam campaigns.",
    subhead: "Next Steps:",
    bullets: [
      "Do not respond to any requests for personal information or payments.",
      "If this is a phone number, block it and report it to your carrier.",
    ],
  },
  disposable_email: {
    header: "Throwaway Email Address",
    body: "This is a temporary or disposable email address. Legitimate businesses do not use these — scammers use them to avoid being traced.",
    subhead: "Next Steps:",
    bullets: [
      "Treat any message from this address as high risk.",
      "Do not click links or provide any information in response.",
    ],
  },
  spam_trap: {
    header: "Known Spam Trap",
    body: "This address is a spam trap — a honeypot used to catch senders who harvest email addresses. Receiving mail from it indicates it was obtained through illegitimate means.",
    subhead: "Next Steps:",
    bullets: [
      "Do not engage with this sender under any circumstances.",
      "Mark as spam and block immediately.",
    ],
  },
  voip_line: {
    header: "VOIP / Internet-Based Number",
    body: "This phone number is routed through an internet-based VOIP service rather than a traditional carrier. VOIP numbers are cheap, disposable, and extremely common in scam operations.",
    subhead: "Next Steps:",
    bullets: [
      "Be highly skeptical of any claims about who is calling or texting from this number.",
      "Never call back numbers you don't recognise — especially VOIP lines.",
    ],
  },
  phishing: {
    header: "Active Phishing Site Detected",
    body: "This URL was identified as a phishing page by one or more threat intelligence databases. It is designed to steal credentials, payment information, or personal data.",
    subhead: "Next Steps:",
    bullets: [
      "Do not visit this URL or enter any information on the page.",
      "If you already did, change your passwords immediately and monitor your accounts.",
    ],
  },
  malware: {
    header: "Malware Distribution Detected",
    body: "This URL is associated with malware distribution. Visiting it may automatically download malicious software to your device.",
    subhead: "Next Steps:",
    bullets: [
      "Do not click this link.",
      "If you already visited it, run a full antivirus scan immediately.",
    ],
  },
  unsafe_url: {
    header: "Flagged as Unsafe",
    body: "This URL was flagged as unsafe by IPQS threat intelligence. It may host phishing pages, malware, or other malicious content.",
    subhead: "Next Steps:",
    bullets: [
      "Avoid visiting this URL.",
      "If you received it in a message, the message itself is likely malicious.",
    ],
  },
  parked_domain: {
    header: "Parked Domain",
    body: "This link points to a parked or inactive domain. Scammers frequently buy cheap parked domains to host temporary, disposable phishing sites.",
    subhead: "Next Steps:",
    bullets: [
      "Do not click the link or enter any credentials.",
      "Close the page immediately.",
    ],
  },
  spam_domain: {
    header: "Known Spam Domain",
    body: "This domain has a verified history of sending aggressive spam or malicious emails.",
    subhead: "Next Steps:",
    bullets: [
      "Mark the sender as spam.",
      "Do not reply or click unsubscribe links, as this confirms your email is active.",
    ],
  },
  inactive_contact: {
    header: "Invalid or Inactive Contact",
    body: "This email address or phone number is flagged as disconnected or unable to receive messages (hard bounce).",
    subhead: "Next Steps:",
    bullets: [
      "This is likely a spoofed sender ID. Do not attempt to reply.",
    ],
  },
  premium_rate: {
    header: "Premium / Toll Rate Number",
    body: "This is a premium-rate phone number. Scammers use these to artificially inflate traffic or charge you massive per-minute fees just for calling or texting them back.",
    subhead: "Next Steps:",
    bullets: [
      "Do not call or text this number back under any circumstances.",
      "Check your phone bill for unauthorized international or premium charges.",
    ],
  },
};

// Map OSINT pill keys to explanation IDs
function getOsintExplanationKey(label, value) {
  if (label === 'RECENT ABUSE') return 'recent_abuse';
  if (label === 'DISPOSABLE EMAIL') return 'disposable_email';
  if (label === 'SPAM TRAP') return 'spam_trap';
  if (label === 'LINE TYPE' && value === 'VOIP') return 'voip_line';
  if (label === 'PHISHING') return 'phishing';
  if (label === 'MALWARE') return 'malware';
  if (label === 'UNSAFE URL') return 'unsafe_url';
  return null;
}

export default function HeroSearch({ T, onAnalyze, hidden = false }) {
  const [activeExplanation, setActiveExplanation] = useState(null);
  const [input, setInput] = useState('');
  const [focused, setFocused] = useState(false);
  const [placeholder, setPlaceholder] = useState(DEFAULT_PLACEHOLDER);
  // Quick Scan lifecycle: idle → running → success | error (see src/asyncStatus.js).
  const scan = useAsyncStatus();
  const { data: result, error, isRunning: loading } = scan;
  const inputRef = useRef(null);

  // Cheap enough to run on every keystroke; see src/utils/inputClassifier.js.
  const routing = classifyForRouting(input);
  const { route, type } = routing;
  const suggestAnalyze = route === 'suggest-analyze' || route === 'analyze-only';
  const canQuickScan = route === 'quick' || route === 'suggest-analyze';

  // Desktop only: focusing on load would pop the keyboard up on phones.
  useEffect(() => {
    if (window.innerWidth >= 768) inputRef.current?.focus({ preventScroll: true });
  }, []);

  // Grow from one row to MAX_ROWS, then scroll. Re-measured when the hero is
  // shown again, because a hidden textarea measures 0.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || hidden) return;
    const max = LINE_HEIGHT * MAX_ROWS + VERTICAL_PADDING;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [input, hidden]);

  function runScan() {
    if (!canQuickScan || scan.isRunning) return;
    scan.run(async () => {
      const recaptchaToken = await getRecaptchaToken('quick_scan');
      if (!recaptchaToken) throw new Error("We couldn't run the quick human check. If you use an ad or script blocker, allow google.com/recaptcha for this site, then try again.");
      const res = await fetch('/api/quick-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: input.trim(), recaptchaToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.message || data.error || 'Scan failed');
      return data;
    });
  }

  // Hands the box over to Analyze Threat. Only ever called from a click or
  // Cmd/Ctrl+Enter — the hint is a suggestion, never an automatic switch.
  function openAnalyze(extra = {}) {
    onAnalyze({ ...buildAnalyzePrefill(input), ...extra });
  }

  function runPrimary() {
    if (suggestAnalyze) openAnalyze(); else runScan();
  }

  function onKeyDown(e) {
    if (e.key !== 'Enter') return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod) { e.preventDefault(); runPrimary(); return; }
    // A pasted message is multi-line: Enter adds a line instead of submitting.
    if (!suggestAnalyze && !e.shiftKey) { e.preventDefault(); runScan(); }
  }

  // A screenshot pasted into the box goes straight to Analyze Threat, which
  // compresses it on submit. Only when the clipboard holds no text, so copying
  // from Word or Excel (which also put an image on the clipboard) still pastes text.
  function onPaste(e) {
    const cb = e.clipboardData;
    if (!cb || cb.getData('text')) return;
    const file = Array.from(cb.items || []).find(i => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    const reader = new FileReader();
    reader.onload = (ev) => openAnalyze({ image: ev.target.result });
    reader.readAsDataURL(file);
  }

  function pickExample(example) {
    setPlaceholder(example);
    inputRef.current?.focus();
  }

  function reset() {
    setInput('');
    scan.reset();
    inputRef.current?.focus();
  }

  const accentRed = '#f43f5e';
  const accentBlue = '#5b6cf8';
  const accentIndigo = '#818cf8';
  const primaryDisabled = loading || route === 'empty';
  const primaryBackground = primaryDisabled
    ? T.innerBg
    : suggestAnalyze ? `linear-gradient(135deg, ${accentBlue}, ${accentIndigo})` : `linear-gradient(135deg, ${accentRed}, #be123c)`;

  return (
    <section className="hero-search" hidden={hidden} aria-labelledby="hero-search-title">
      <h2 id="hero-search-title" className="hero-search-title" style={{ color: T.text }}>Is this a scam? Check it in seconds.</h2>
      <p className="hero-search-sub" style={{ color: T.text3 }}>Paste a phone number, email address, or link.</p>

      <div className="hero-search-row">
        <div
          className="hero-search-box"
          style={{
            background: T.cardBg,
            border: `1.5px solid ${focused ? accentBlue : T.cardBorder}`,
            boxShadow: focused ? `0 0 0 3px ${accentBlue}33` : 'none',
          }}
        >
          <label htmlFor="hero-search-input" className="hero-search-label">Phone number, email address, link or message to check</label>
          <textarea
            id="hero-search-input"
            ref={inputRef}
            className="hero-search-input"
            value={input}
            onChange={e => { setInput(e.target.value); scan.reset(); }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={placeholder}
            rows={1}
            disabled={loading}
            aria-describedby="hero-search-detected"
            style={{ color: T.text, opacity: loading ? 0.5 : 1 }}
          />
          <div id="hero-search-detected" className="hero-search-detected" style={{ color: T.text3 }}>
            {route !== 'empty' && (
              <>detected: <span aria-hidden="true" style={{ color: TYPE_COLORS[type] }}>●</span> {TYPE_LABELS[type]}</>
            )}
          </div>
        </div>

        <div className="hero-search-actions">
          <button
            type="button"
            className="hero-search-primary"
            onClick={runPrimary}
            disabled={primaryDisabled}
            style={{ background: primaryBackground, color: primaryDisabled ? T.text3 : '#fff' }}
          >
            {loading ? 'SCANNING...' : suggestAnalyze ? 'ANALYZE FULL MESSAGE →' : 'QUICK SCAN'}
          </button>
          {route === 'suggest-analyze' && (
            <button type="button" className="hero-search-text-btn" onClick={runScan} disabled={loading} style={{ color: T.text3 }}>
              Quick scan anyway
            </button>
          )}
          {result && (
            <button type="button" className="hero-search-text-btn" onClick={reset} style={{ color: T.text3, border: `1px solid ${T.cardBorder}` }}>
              CLEAR
            </button>
          )}
        </div>
      </div>

      {/* Suggestion only — the user decides. */}
      <div aria-live="polite">
        {suggestAnalyze && (
          <div className="hero-search-hint" style={{ background: `${accentIndigo}12`, border: `1px solid ${accentIndigo}40`, color: T.text2 }}>
            <span aria-hidden="true">🔬 </span>
            This looks like a full message. Analyze Threat checks the sender, links, wording and screenshots together.
            {route === 'analyze-only' && (
              <div className="hero-search-hint-limit" style={{ color: T.text3 }}>
                Quick Scan handles up to {QUICK_SCAN_MAX_CHARS.toLocaleString('en-US')} characters.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="hero-search-chips">
        <span className="hero-search-try" style={{ color: T.text4 }}>TRY:</span>
        {EXAMPLES.map(ex => (
          <button
            key={ex.label}
            type="button"
            className="hero-search-chip"
            onClick={() => pickExample(ex.placeholder)}
            style={{ color: T.text3, background: T.innerBg, border: `1px solid ${T.cardBorder}` }}
          >
            {ex.label}
          </button>
        ))}
      </div>

      <button
        type="button"
        className="hero-search-cta"
        onClick={() => openAnalyze()}
        style={{ background: T.cardBg, border: `1px solid ${T.cardBorder}`, color: T.text }}
        onMouseEnter={e => { e.currentTarget.style.borderColor = accentIndigo; }}
        onMouseLeave={e => { e.currentTarget.style.borderColor = T.cardBorder; }}
      >
        <span className="hero-search-cta-icon" aria-hidden="true">🔬</span>
        <span className="hero-search-cta-text">
          <span className="hero-search-cta-title" style={{ color: accentIndigo }}>GOT A CONFUSING EMAIL, TEXT, OR DM?</span>
          <span className="hero-search-cta-sub" style={{ color: T.text3 }}>Paste the whole thing for a full analysis</span>
        </span>
        <span className="hero-search-cta-name" style={{ color: accentIndigo }}>ANALYZE THREAT</span>
        <span className="hero-search-cta-arrow" aria-hidden="true" style={{ color: accentIndigo }}>→</span>
      </button>

      {(loading || error || result) && (
        <div className="hero-search-result" style={{ background: T.cardBg, border: `1.5px solid ${T.cardBorder}` }}>
          {/* Loading */}
          {loading && (
            <div style={{ padding: '16px 18px', display: 'flex', alignItems: 'center', gap: 10 }}>
              {[0,1,2].map(d => (
                <div key={d} style={{
                  width: 7, height: 7, borderRadius: '50%', background: accentBlue,
                  animation: 'investigatorPulse 1.2s ease-in-out infinite',
                  animationDelay: `${d * 0.2}s`,
                }} />
              ))}
              <span style={{ fontFamily: 'monospace', fontSize: 10, color: T.text3, letterSpacing: 2 }}>RUNNING SCAN...</span>
            </div>
          )}

          {/* Error */}
          {error && (
            <div style={{ padding: '14px 18px', background: 'rgba(244,63,94,0.05)' }}>
              <span style={{ fontFamily: 'monospace', fontSize: 11, color: accentRed }}>ERROR: {error}</span>
            </div>
          )}

          {/* Result */}
          {result && !loading && (
            <div style={{ padding: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 14 }}>
                <div style={{
                  width: 64, height: 64, borderRadius: '50%',
                  border: `3px solid ${SCORE_COLOR(result.score)}`,
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  flexShrink: 0, background: `${SCORE_COLOR(result.score)}10`,
                }}>
                  <div style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: SCORE_COLOR(result.score), lineHeight: 1 }}>{result.score}</div>
                  <div style={{ fontFamily: 'monospace', fontSize: 7, color: SCORE_COLOR(result.score), letterSpacing: 1 }}>/100</div>
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                    <span style={{
                      fontFamily: 'monospace', fontSize: 9, letterSpacing: 2, fontWeight: 700,
                      color: SCORE_COLOR(result.score), background: `${SCORE_COLOR(result.score)}18`,
                      border: `1px solid ${SCORE_COLOR(result.score)}40`, borderRadius: 5, padding: '2px 8px',
                    }}>{SCORE_LABEL(result.score)}</span>
                    <span style={{
                      fontFamily: 'monospace', fontSize: 9, letterSpacing: 1,
                      color: T.text3, background: 'rgba(255,255,255,0.04)',
                      border: `1px solid ${T.cardBorder}`, borderRadius: 5, padding: '2px 8px',
                      textTransform: 'uppercase',
                    }}>{result.category_label || result.category}</span>
                    <span style={{
                      fontFamily: 'monospace', fontSize: 9, letterSpacing: 1,
                      color: '#a78bfa', background: 'rgba(167,139,250,0.08)',
                      border: '1px solid rgba(167,139,250,0.2)', borderRadius: 5, padding: '2px 8px',
                      textTransform: 'uppercase',
                    }}>{result.input_type}</span>
                  </div>
                  <div style={{ fontFamily: 'sans-serif', fontSize: 13, color: T.text2, lineHeight: 1.5 }}>
                    {result.summary}
                  </div>
                </div>
              </div>

              {/* AI tags */}
              {Array.isArray(result.tags) && result.tags.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: result.osint ? 8 : 0 }}>
                  {result.tags.map(tag => (
                    <span key={tag} style={{
                      fontFamily: 'monospace', fontSize: 9, letterSpacing: 1,
                      color: T.text3, background: 'rgba(255,255,255,0.04)',
                      border: `1px solid ${T.cardBorder}`, borderRadius: 5, padding: '2px 8px',
                      textTransform: 'uppercase',
                    }}>{tag}</span>
                  ))}
                </div>
              )}

              {/* OSINT pills */}
              {result.osint && (() => {
                const isVoip = result.osint.line_type === 'VOIP';
                const isInactive = result.osint.active === false || result.osint.valid === false;
                const clickablePills = [
                  result.osint.recent_abuse && { key: 'recent_abuse', label: 'RECENT ABUSE' },
                  result.osint.disposable && { key: 'disposable_email', label: 'DISPOSABLE EMAIL' },
                  result.osint.spam_trap && { key: 'spam_trap', label: 'SPAM TRAP' },
                  isVoip && { key: 'voip_line', label: 'LINE TYPE VOIP' },
                  result.osint.phishing && { key: 'phishing', label: 'PHISHING' },
                  result.osint.malware && { key: 'malware', label: 'MALWARE' },
                  result.osint.unsafe && { key: 'unsafe_url', label: 'UNSAFE URL' },
                  result.osint.parking && { key: 'parked_domain', label: 'PARKED DOMAIN' },
                  result.osint.spamming && { key: 'spam_domain', label: 'SPAM DOMAIN' },
                  isInactive && { key: 'inactive_contact', label: 'INACTIVE CONTACT' },
                  result.osint.premium && { key: 'premium_rate', label: 'PREMIUM LINE' },
                ].filter(Boolean);
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {result.osint.fraud_score !== null && (
                        <OsintPill label="IPQS FRAUD" value={`${result.osint.fraud_score}/100`} color={result.osint.fraud_score > 50 ? accentRed : '#34d399'} T={T} />
                      )}
                      {result.osint.recent_abuse && <OsintPill label="RECENT ABUSE" value="FLAGGED" color={accentRed} T={T} />}
                      {result.osint.disposable && <OsintPill label="DISPOSABLE EMAIL" value="YES" color="#fb923c" T={T} />}
                      {result.osint.spam_trap && <OsintPill label="SPAM TRAP" value="YES" color={accentRed} T={T} />}
                      {result.osint.line_type && <OsintPill label="LINE TYPE" value={result.osint.line_type} color={isVoip ? accentRed : T.text3} T={T} />}
                      {result.osint.carrier && <OsintPill label="CARRIER" value={result.osint.carrier} color={T.text3} T={T} />}
                      {result.osint.name && <OsintPill label="NAME" value={result.osint.name} color={T.text3} T={T} />}
                      {result.osint.active === false && <OsintPill label="ACTIVE" value="NO" color="#fb923c" T={T} />}
                      {result.osint.premium && <OsintPill label="PREMIUM LINE" value="YES" color="#fb923c" T={T} />}
                      {result.osint.valid === false && <OsintPill label="VALID INBOX" value="NO" color="#fb923c" T={T} />}
                      {result.osint.phishing && <OsintPill label="PHISHING" value="DETECTED" color={accentRed} T={T} />}
                      {result.osint.malware && <OsintPill label="MALWARE" value="DETECTED" color={accentRed} T={T} />}
                      {result.osint.unsafe && <OsintPill label="UNSAFE URL" value="YES" color="#fb923c" T={T} />}
                      {result.osint.parking && <OsintPill label="PARKED DOMAIN" value="YES" color="#fb923c" T={T} />}
                      {result.osint.spamming && <OsintPill label="SPAM DOMAIN" value="YES" color={accentRed} T={T} />}
                      {result.osint.risk_score !== null && result.osint.type === 'url' && (
                        <OsintPill label="URL RISK" value={`${result.osint.risk_score}/100`} color={result.osint.risk_score > 50 ? accentRed : '#34d399'} T={T} />
                      )}
                      {result.osint.type === 'url' && result.osint.domain_age && (
                        <OsintPill
                          label="DOMAIN AGE"
                          value={result.osint.domain_age.status === 'known'
                            ? `${result.osint.domain_age.days} DAYS${result.osint.domain_age.iso ? ` (${result.osint.domain_age.iso.slice(0, 10)})` : ''}`
                            : 'UNKNOWN'}
                          color={T.text3}
                          T={T}
                        />
                      )}
                    </div>

                    {/* "What does this mean?" buttons — one per explainable flag */}
                    {clickablePills.length > 0 && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {clickablePills.map(({ key, label }) => (
                          <button
                            key={key}
                            onClick={() => setActiveExplanation(activeExplanation === key ? null : key)}
                            style={{
                              background: activeExplanation === key ? 'rgba(244,63,94,0.08)' : 'none',
                              border: `1px solid ${activeExplanation === key ? '#f43f5e60' : T.cardBorder}`,
                              borderRadius: 6,
                              padding: '4px 10px',
                              cursor: 'pointer',
                              fontFamily: 'monospace',
                              fontSize: 9,
                              letterSpacing: 1,
                              color: activeExplanation === key ? accentRed : T.text3,
                              transition: 'all 0.15s',
                            }}
                          >
                            {activeExplanation === key ? '✕ close' : `? what is ${label}?`}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Explanation flyout */}
              {activeExplanation && TAG_EXPLANATIONS[activeExplanation] && (
                <ExplanationFlyout
                  explanation={TAG_EXPLANATIONS[activeExplanation]}
                  onClose={() => setActiveExplanation(null)}
                  T={T}
                />
              )}

              {/* Scan reference — quote this when disputing a result */}
              {result.scan_id && (
                <div style={{
                  marginTop: 10, paddingTop: 8, borderTop: `1px solid ${T.cardBorder}`,
                  fontFamily: 'monospace', fontSize: 9, letterSpacing: 0.5, color: T.text4,
                }}>
                  SCAN ID: <span style={{ color: T.text3, userSelect: 'all' }}>{result.scan_id}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function OsintPill({ label, value, color, T }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 5,
      background: `${color}10`, border: `1px solid ${color}30`,
      borderRadius: 6, padding: '3px 10px',
    }}>
      <span style={{ fontFamily: 'monospace', fontSize: 9, letterSpacing: 1, color: T.text3 }}>{label}</span>
      <span style={{ fontFamily: 'monospace', fontSize: 9, fontWeight: 700, color }}>{value}</span>
    </div>
  );
}

function ExplanationFlyout({ explanation, onClose, T }) {
  return (
    <div style={{
      marginTop: 12,
      background: T.innerBg,
      border: `1px solid ${T.innerBorder}`,
      borderRadius: 12,
      padding: '16px 18px',
      position: 'relative',
      animation: 'slideDown 0.15s ease',
    }}>
      <button
        onClick={onClose}
        style={{
          position: 'absolute', top: 10, right: 10,
          background: 'none', border: 'none', cursor: 'pointer',
          color: T.text3, fontSize: 14, lineHeight: 1, padding: '2px 6px',
        }}
      >×</button>

      <div style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 700, color: T.text, marginBottom: 8, paddingRight: 24 }}>
        {explanation.header}
      </div>
      <p style={{ fontFamily: 'Georgia, serif', fontSize: 13, color: T.text2, lineHeight: 1.7, margin: '0 0 12px' }}>
        {explanation.body}
      </p>
      <div style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 700, color: T.text, marginBottom: 8 }}>
        {explanation.subhead}
      </div>
      <ul style={{ margin: '0 0 12px', paddingLeft: 16 }}>
        {explanation.bullets.map((b, i) => (
          <li key={i} style={{ fontFamily: 'Georgia, serif', fontSize: 13, color: T.text2, lineHeight: 1.7, marginBottom: i < explanation.bullets.length - 1 ? 6 : 0 }}>
            {b}
          </li>
        ))}
      </ul>
      <div style={{ fontFamily: 'monospace', fontSize: 9, color: T.text4, letterSpacing: 1 }}>
        Contact us at contact@phishscore.ai with any questions.
      </div>
    </div>
  );
}
