// assemble-artifact: build the document that actually goes into an artifact
// frame. Model-authored HTML never reaches the frame unwrapped — everything
// this module prepends is load-bearing, and each part is explained where it
// is emitted rather than here.

/**
 * The policy every artifact document carries.
 *
 * `connect-src 'none'` is the whole no-network decision: an artifact inlines
 * its data and its libraries or it does without them. The rest closes the
 * remaining ways a document can talk to somewhere else — `img-src` admits no
 * remote host, so there is no pixel beacon, and `form-action 'none'` blocks a
 * POST even if the sandbox ever gained `allow-forms`.
 *
 * Several policies on one document combine *restrictively*, so a model that
 * writes its own `<meta http-equiv="Content-Security-Policy">` can only
 * tighten this, never loosen it — and a `<meta>` CSP outside `<head>` is
 * ignored outright, which is where a model's would land (see
 * {@link assembleArtifact}).
 *
 * `'unsafe-eval'` is granted deliberately. Charting code the model inlines
 * routinely builds functions at runtime, and inside an opaque origin with no
 * network, the ability to eval buys an attacker nothing it did not already
 * have by writing the script in the first place.
 */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** Message tag the height reporter posts, so the parent ignores unrelated traffic. */
export const ARTIFACT_MESSAGE = 'dsh-artifact-height'

/**
 * Storage that answers instead of throwing.
 *
 * An artifact frame has an opaque origin, where touching `localStorage`
 * throws `SecurityError` — verified under Electron 44, not assumed. That
 * matters more than it looks: an uncaught throw abandons the rest of the
 * `<script>` it occurred in, so every listener declared after that line never
 * binds. The repo has measured this exact failure before and recorded that it
 * is *invisible* — the page still renders, and only the interactions are dead
 * (`.agents/notes/implemented/feature/2026-07-31-web-workspace-file-links.md`).
 *
 * So the shim is not a convenience. It is what keeps a model's perfectly
 * ordinary `localStorage.getItem(…)` from silently killing its own page.
 * Values live for the life of the frame and are visible to nobody.
 */
const STORAGE_SHIM = `(function(){
  function store(){
    var map = Object.create(null)
    return {
      getItem: function(k){ var v = map[String(k)]; return v === undefined ? null : v },
      setItem: function(k, v){ map[String(k)] = String(v) },
      removeItem: function(k){ delete map[String(k)] },
      clear: function(){ map = Object.create(null) },
      key: function(i){ var ks = Object.keys(map); return i < ks.length ? ks[i] : null },
      get length(){ return Object.keys(map).length },
    }
  }
  var names = ['localStorage', 'sessionStorage']
  for (var i = 0; i < names.length; i++) {
    try { Object.defineProperty(window, names[i], { value: store(), configurable: true }) } catch (e) { /* leave the throwing native in place */ }
  }
})();`

/**
 * Report content height to the parent.
 *
 * The parent cannot measure an opaque-origin document, and an artifact left
 * at a guessed height is either clipped or floating in dead space. The frame
 * measures itself and posts the number out; the parent decides whether to
 * believe it by comparing `event.source` against the frame's own
 * `contentWindow`. Identity, not origin — a sandboxed frame's origin is the
 * string `"null"` and proves nothing about which frame sent the message.
 */
const HEIGHT_REPORTER = `(function(){
  var reported = 0
  var previous = -1
  function measure(){
    var d = document.documentElement
    var b = document.body
    if (!d || !b) return -1
    var h = Math.max(d.scrollHeight, b.scrollHeight, d.offsetHeight, b.offsetHeight)
    // A page wider than the frame grows a horizontal scrollbar, and that bar
    // takes its height out of the viewport AFTER this measurement. Unreported,
    // the content no longer fits the height we just asked for and a vertical
    // scrollbar appears beside it — two scrollbars for one overflow.
    if (d.scrollWidth > d.clientWidth) h += Math.max(d.offsetHeight - d.clientHeight, 16)
    return h
  }
  function send(){
    var h = measure()
    if (h < 0) return
    // Viewport units resolve against the height we last set, so a page using
    // \`min-height:100vh\` plus any trailing content measures taller on every
    // pass and walks itself to the ceiling. A real layout settles; a feedback
    // loop never does. So growth has to be confirmed: only a height that
    // measured the same twice in a row is believed.
    var stable = h === previous
    previous = h
    if (reported !== 0 && !stable) return
    if (h === reported) return
    reported = h
    try { parent.postMessage({ type: ${JSON.stringify(ARTIFACT_MESSAGE)}, height: h }, '*') } catch (e) { /* parent is gone */ }
  }
  if (typeof ResizeObserver === 'function') {
    try {
      var observer = new ResizeObserver(send)
      observer.observe(document.documentElement)
      if (document.body) observer.observe(document.body)
    } catch (e) { /* fall through to the listeners below */ }
  }
  window.addEventListener('load', send)
  document.addEventListener('DOMContentLoaded', send)
  send()
})();`

/** Baseline so an artifact that sets no styles is not transparent-on-transparent. */
const BASE_STYLE = 'html,body{margin:0;padding:0;background:#fff;color:#111;'
  + 'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;}'

/**
 * Undo full-viewport sizing on the document itself.
 *
 * A model writing a standalone page reaches for `min-height:100vh` as a
 * matter of habit, which is right in a browser tab and wrong in a frame that
 * sizes itself to its content: `100vh` resolves against the height the parent
 * last set, so the document can never measure shorter than it already is, and
 * any content below it makes each pass taller than the one before.
 *
 * This lands after the model's own styles, so it wins on order at equal
 * specificity, and carries `!important` for the rest. It only frees the
 * document from the viewport — a child element sized in `vh` still resolves
 * against the frame, which is why the reporter also refuses unconfirmed
 * growth.
 */
const HEIGHT_RESET = 'html,body{height:auto!important;min-height:0!important;}'

/**
 * Wrap model-authored HTML into a complete artifact document.
 *
 * The model's markup is placed in `<body>` verbatim, whether it wrote a
 * fragment or a whole document. A whole document survives it: the parser
 * discards the nested `<html>`/`<head>`/`<body>` tags and keeps their
 * contents, so inline `<style>` still applies. It also means a model's own
 * `<meta>` CSP lands outside `<head>`, where the browser ignores it — this
 * function owns the only policy that is enforced.
 *
 * Ordering is the contract: our CSP first, then the shims, then the model.
 * Nothing the model wrote executes before the storage shim is installed.
 * @param html - The fence body exactly as the model wrote it.
 * @returns A full document for the frame's `srcdoc`.
 */
export function assembleArtifact(html: string): string {
  return '<!doctype html><html><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`
    + `<style>${BASE_STYLE}</style>`
    + `<script>${STORAGE_SHIM}</script>`
    + `</head><body>${html}<style>${HEIGHT_RESET}</style>`
    + `<script>${HEIGHT_REPORTER}</script></body></html>`
}
