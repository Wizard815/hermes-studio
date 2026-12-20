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

/** Text that sits safely inside <script>: no closing tag, no HTML comment start. */
export function scriptSafe(code: string): string {
  return code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')
}

/** JSON that sits safely inside <script>. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value ?? {}).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

export interface PreviewRuntime { react: string; reactDom: string }

/**
 * The whole document. `compiled` is the artifact after Studio's checks and
 * sucrase (CommonJS: require('react'), exports.default). `nonce` ties the
 * frame's answers to this drawing.
 */
export function previewDocument(compiled: string, data: unknown, runtime: PreviewRuntime, nonce: string, dark = false): string {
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
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${dark ? 'dark' : 'light dark'}">
<style>
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: Canvas; color: CanvasText; }
#studio-error { margin: 12px; padding: 12px; border: 1px solid; border-radius: 8px; font: 13px/1.4 ui-monospace, monospace; white-space: pre-wrap; }
</style>
</head>
<body>
<div id="root"></div>
<div id="studio-error" role="alert" hidden></div>
<script>${scriptSafe(runtime.react)}</script>
<script>${scriptSafe(runtime.reactDom)}</script>
<script>${boot}</script>
</body>
</html>`
}
