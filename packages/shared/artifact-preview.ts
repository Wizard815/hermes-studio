/**
 * The sealed page a React artifact is drawn in (docs/artifacts.md). The
 * Artifacts page puts it in an iframe with sandbox="allow-scripts" (no
 * same-origin: it can't read Studio's storage, cookies or API) and this page's
 * own CSP has no connect, frame or outside sources. React comes inline, so
 * nothing is fetched. The page tells its parent only whether it drew.
 */

export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** The message the frame posts to its parent. */
export const PREVIEW_MESSAGE = 'studio-artifact-preview'

/** The message the parent posts to the frame: pin mode on or off, and the pins to draw. */
export const PINS_MESSAGE = 'studio-artifact-pins'

export interface PinDot { n: number; x: number; y: number; done?: boolean; slide?: number }

/** A click in pin mode, as the frame reports it. */
export interface PinClick { x: number; y: number; target: string; slide?: number }

/**
 * The pins script: runs before the artifact, in its own scope. In pin mode a
 * click anywhere is caught first (the artifact never sees it) and reported as
 * where it was (x in % of the page width, y in px down the page) and what was
 * under it, in words. A pin report is only a place: nothing happens until
 * the person writes a note and adds it on Studio's page.
 */
export function pinsScript(nonce: string): string {
  return `
(function () {
  var nonce = ${JSON.stringify(nonce)};
  var mode = false, pins = [], layer = null;
  function words(el) {
    var text = el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title')) || el.textContent || '';
    return String(text).replace(/\\s+/g, ' ').trim().slice(0, 60);
  }
  function describe(el) {
    if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return 'the page';
    var piece = el.closest && el.closest('.studio-diagram g.node, .studio-diagram g.cluster, .studio-diagram g.edgeLabel, .studio-diagram g.mindmap-node, .studio-diagram .actor');
    if (piece && words(piece)) return ('diagram piece "' + words(piece) + '"').slice(0, 200);
    var svg = el.closest && el.closest('svg');
    if (svg) el = svg;
    var tag = el.tagName.toLowerCase(), role = el.getAttribute('role');
    var kind = svg ? 'chart' : (tag === 'button' || role === 'button') ? 'button' : tag === 'a' ? 'link'
      : /^h[1-6]$/.test(tag) ? 'heading' : tag === 'img' ? 'image' : /^(input|select|textarea)$/.test(tag) ? 'field'
      : /^(li|td|th|tr)$/.test(tag) ? 'list item' : /^(p|span|strong|em|small|label)$/.test(tag) ? 'text' : 'box';
    var name = words(el), out = kind + (name ? ' "' + name + '"' : '');
    var section = el.closest && el.closest('section,article,header,footer,nav,aside,main,form');
    // The nearest heading above says where it is; a section whose heading comes later still has its name.
    var all = (section || document).querySelectorAll('h1,h2,h3,h4'), head = section ? all[0] : null;
    for (var i = 0; i < all.length; i++) if (all[i].compareDocumentPosition(el) & 4) head = all[i];
    if (head && !head.contains(el) && head !== el) out += ' in "' + words(head) + '"';
    return out.slice(0, 200);
  }
  function draw() {
    document.documentElement.classList.toggle('studio-pin-mode', mode);
    if (!layer) { layer = document.createElement('div'); layer.id = 'studio-pins'; layer.setAttribute('aria-hidden', 'true'); document.body.appendChild(layer); }
    layer.textContent = '';
    for (var i = 0; i < pins.length && i < 40; i++) {
      var p = pins[i], at = Number(document.body.getAttribute('data-slide')) || 0;
      if (p.slide && at && p.slide !== at) continue;
      var dot = document.createElement('div');
      dot.className = 'studio-pin' + (p.done ? ' studio-pin--done' : '');
      dot.textContent = String(Number(p.n) || i + 1);
      dot.style.left = 'calc(' + Math.max(0, Math.min(100, Number(p.x) || 0)) + '% - 12px)';
      dot.style.top = (Math.max(0, Number(p.y) || 0) - 12) + 'px';
      layer.appendChild(dot);
    }
  }
  window.addEventListener('message', function (event) {
    var m = event.data;
    if (event.source !== parent || !m || m.type !== ${JSON.stringify(PINS_MESSAGE)} || m.nonce !== nonce) return;
    mode = m.mode === true;
    pins = Array.isArray(m.pins) ? m.pins : [];
    draw();
  });
  window.addEventListener('studio-slide', draw);
  function catchIt(event) {
    // Studio's own slide and zoom buttons keep working while you comment.
    if (!mode || (event.target.closest && event.target.closest('#studio-nav'))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click') return;
    var width = Math.max(document.documentElement.scrollWidth, 1);
    try {
      parent.postMessage({ type: ${JSON.stringify(PREVIEW_MESSAGE)}, kind: 'pin', nonce: nonce, x: Math.round(event.pageX / width * 1000) / 10, y: Math.round(event.pageY), target: describe(event.target), slide: Number(document.body.getAttribute('data-slide')) || undefined }, '*');
    } catch (e) {}
  }
  ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit'].forEach(function (name) { window.addEventListener(name, catchIt, true); });
})();
`
}

/** Text that sits safely inside <script>: no closing tag, no HTML comment start. */
export function scriptSafe(code: string): string {
  return code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')
}

/** JSON that sits safely inside <script>. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value ?? {}).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export interface PreviewRuntime { react: string; reactDom: string }

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export interface PageOptions {
  dark?: boolean
  /** The page's own title. A shared link needs one. */
  title?: string
  /** A page on its own (a shared link): nobody comments, so there is no pins script. */
  alone?: boolean
}

/** What every sealed page has in common: its CSP, the pins layer, the error box, then its own scripts. */
export function sealedPage(page: { css?: string; body: string; scripts: string[] }, nonce: string, options: PageOptions = {}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${options.dark ? 'dark' : 'light dark'}">
<title>${escapeHtml(options.title || 'Artifact')}</title>
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: Canvas; color: CanvasText; }
body { position: relative; }
.studio-pin-mode, .studio-pin-mode * { cursor: crosshair !important; }
#studio-pins { position: absolute; inset: 0; pointer-events: none; z-index: 2147483647; }
.studio-pin { position: absolute; width: 24px; height: 24px; border-radius: 50% 50% 50% 0; background: #c8941f; color: #1b1406; border: 2px solid #fff; font: 700 12px/20px system-ui, sans-serif; text-align: center; box-shadow: 0 1px 4px rgba(0,0,0,.35); }
.studio-pin--done { background: #6b7280; color: #fff; }
#studio-error { margin: 12px; padding: 12px; border: 1px solid; border-radius: 8px; font: 13px/1.4 ui-monospace, monospace; white-space: pre-wrap; }
${page.css || ''}
</style>
</head>
<body>
${page.body}
<div id="studio-error" role="alert" hidden></div>
${[...(options.alone ? [] : [pinsScript(nonce)]), ...page.scripts].map(script => `<script>${script}</script>`).join('\n')}
</body>
</html>`
}

/**
 * The whole document. `compiled` is the artifact after Studio's checks and
 * sucrase (CommonJS: require('react'), exports.default). `nonce` ties the
 * frame's answers to this drawing.
 */
export function previewDocument(compiled: string, data: unknown, runtime: PreviewRuntime, nonce: string, options: PageOptions = {}): string {
  const boot = `
(function () {
  var nonce = ${JSON.stringify(nonce)};
  function tell(ok, error) {
    try { parent.postMessage({ type: ${JSON.stringify(PREVIEW_MESSAGE)}, nonce: nonce, ok: ok, error: error ? String(error).slice(0, 400) : '' }, '*'); } catch (e) {}
  }
  function show(error) {
    var box = document.getElementById('studio-error');
    box.textContent = 'This artifact hit an error while drawing: ' + error;
    box.hidden = false;
  }
  var told = false;
  function fail(error) { if (told) return; told = true; show(error); tell(false, error); }
  window.addEventListener('error', function (event) { fail(event.message || 'Script error'); });
  window.addEventListener('unhandledrejection', function (event) { fail(event.reason && event.reason.message || String(event.reason)); });
  var exports = {}, module = { exports: exports };
  function require(name) {
    if (name === 'react') return React;
    throw new Error('Only "react" can be imported in an artifact, not "' + name + '".');
  }
  try {
    (function (require, exports, module, React) {
${scriptSafe(compiled)}
;if (!exports.default && typeof App === 'function') exports.default = App;
    })(require, exports, module, React);
    var App = (module.exports && module.exports.default) || exports.default;
    if (typeof App !== 'function') throw new Error('It exports no component: write export default function App({ data }) { ... }.');
    var Guard = (function (Base) {
      function Guard(props) { Base.call(this, props); this.state = { error: null }; }
      Guard.prototype = Object.create(Base.prototype);
      Guard.prototype.constructor = Guard;
      Guard.getDerivedStateFromError = function (error) { return { error: error }; };
      Guard.prototype.componentDidCatch = function (error) { fail(error && error.message || String(error)); };
      Guard.prototype.render = function () { return this.state.error ? null : this.props.children; };
      return Guard;
    })(React.Component);
    var data = ${jsonForScript(data)};
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Guard, null, React.createElement(App, { data: data })));
    setTimeout(function () { if (!told) { told = true; tell(true, ''); } }, 300);
  } catch (error) { fail(error && error.message || String(error)); }
})();
`
  return sealedPage({ body: '<div id="root"></div>', scripts: [scriptSafe(runtime.react), scriptSafe(runtime.reactDom), boot] }, nonce, options)
}
