import type { PaperStack } from './artifacts'
import { PREVIEW_MESSAGE, scriptSafe, sealedPage, type PageOptions } from './artifact-preview'

/**
 * Documents, diagrams and slides drawn (docs/artifacts.md). Studio's server
 * turns the text into HTML with raw HTML off, so there is nothing of the
 * model's to run here. The page is sealed the same way as a React artifact;
 * the only scripts are Mermaid (inline) and the slide and zoom buttons.
 */

/** The class on a diagram's box. The server writes it, this page draws what is inside. */
export const DIAGRAM_CLASS = 'studio-diagram'
export const hasDiagram = (html: string) => html.includes(`class="${DIAGRAM_CLASS}"`)

const CSS = `
:root { --line: color-mix(in srgb, CanvasText 18%, transparent); --soft: color-mix(in srgb, CanvasText 6%, transparent); --link: #1f5fd0; }
@media (prefers-color-scheme: dark) { :root { --link: #8ab4ff; } }
body { line-height: 1.6; overflow-wrap: anywhere; }
a { color: var(--link); }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 .5em; text-wrap: balance; }
h1 { font-size: 1.9em; } h2 { font-size: 1.35em; } h3 { font-size: 1.1em; }
p, ul, ol, table, pre, blockquote, figure { margin: 0 0 1em; }
ul, ol { padding-left: 1.5em; } li { margin: .25em 0; }
li.is-task { list-style: none; margin-left: -1.4em; }
code { font: .9em ui-monospace, monospace; background: var(--soft); border-radius: 4px; padding: .1em .3em; }
pre { overflow: auto; padding: 12px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--soft); }
pre code { background: none; padding: 0; }
.table { overflow-x: auto; margin: 0 0 1em; } .table table { margin: 0; }
table { border-collapse: collapse; } th, td { border-bottom: 1px solid var(--line); padding: 6px 14px 6px 0; text-align: left; vertical-align: top; overflow-wrap: normal; }
blockquote { margin-left: 0; padding: 2px 0 2px 14px; border-left: 3px solid var(--line); }
hr { border: 0; border-top: 1px solid var(--line); margin: 2em 0; }
img { max-width: 100%; }
/* Diagrams stay on a light sheet in dark mode too: chats and people write light box colours into them. */
.studio-diagram { overflow: auto; background: #fff; color: #1b1f24; color-scheme: light; border-radius: 8px; padding: 8px; } .studio-diagram svg { display: block; max-width: 100%; height: auto; margin: 0 auto; }
.studio-diagram pre { white-space: pre-wrap; }
.doc { max-width: 46rem; margin: 0 auto; padding: 24px 20px 64px; } .doc > :first-child { margin-top: 0; }
#studio-nav { position: fixed; inset: auto 0 0; display: flex; gap: 8px; align-items: center; justify-content: center; padding: 6px; background: Canvas; border-top: 1px solid var(--line); z-index: 5; font-size: 14px; }
#studio-nav button { min-width: 44px; min-height: 44px; border: 1px solid var(--line); border-radius: 8px; background: Canvas; color: CanvasText; font: inherit; cursor: pointer; }
#studio-nav button:disabled { opacity: .4; cursor: default; }
#studio-nav button:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
#studio-nav output { min-width: 5em; text-align: center; font-variant-numeric: tabular-nums; }
.is-diagram { padding: 16px 16px 72px; } .is-diagram .studio-diagram { margin: 0; }
.slide { display: none; min-height: 100vh; padding: clamp(20px, 5vw, 72px) clamp(20px, 7vw, 110px) 84px; flex-direction: column; justify-content: center; font-size: clamp(16px, 2.3vw, 30px); line-height: 1.45; }
.slide.is-on { display: flex; } .slide > :first-child { margin-top: 0; }
.slide h1 { font-size: 2.1em; } .slide h2 { font-size: 1.55em; }
.slide .studio-diagram svg { width: 100%; max-height: 62vh; }
@media print { #studio-nav, #studio-pins { display: none; } .slide { display: flex; break-after: page; } }
`

const button = (id: string, name: string, sign: string) => `<button type="button" id="${id}" aria-label="${name}" title="${name}">${sign}</button>`

/** The whole page. `html` comes from the server's own renderer; `mermaid` is needed only when it holds a diagram. */
export function paperDocument(stack: PaperStack, html: string, mermaid: string, nonce: string, options: PageOptions = {}): string {
  const boot = `
(function () {
  var nonce = ${JSON.stringify(nonce)}, stack = ${JSON.stringify(stack)}, told = false;
  function tell(ok, error) {
    if (told) return; told = true;
    try { parent.postMessage({ type: ${JSON.stringify(PREVIEW_MESSAGE)}, nonce: nonce, ok: ok, error: error ? String(error).slice(0, 400) : '' }, '*'); } catch (e) {}
  }
  function fail(error) {
    var box = document.getElementById('studio-error');
    box.textContent = 'This diagram hit an error while drawing: ' + error;
    box.hidden = false;
    tell(false, error);
  }
  var slides = [].slice.call(document.querySelectorAll('.slide')), at = 0;
  function show(n) {
    if (!slides.length) return;
    at = Math.max(0, Math.min(slides.length - 1, n));
    slides.forEach(function (s, i) { s.classList.toggle('is-on', i === at); });
    document.body.setAttribute('data-slide', at + 1);
    document.getElementById('studio-at').textContent = (at + 1) + ' of ' + slides.length;
    document.getElementById('studio-prev').disabled = at === 0;
    document.getElementById('studio-next').disabled = at === slides.length - 1;
    window.scrollTo(0, 0);
    window.dispatchEvent(new Event('studio-slide'));
  }
  if (stack === 'slides') {
    document.getElementById('studio-prev').onclick = function () { show(at - 1); };
    document.getElementById('studio-next').onclick = function () { show(at + 1); };
    window.addEventListener('keydown', function (event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      var k = event.key, onButton = event.target.closest && event.target.closest('button,a');
      if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !onButton)) show(at + 1);
      else if (k === 'ArrowLeft' || k === 'PageUp') show(at - 1);
      else if (k === 'Home') show(0);
      else if (k === 'End') show(slides.length - 1);
      else return;
      event.preventDefault();
    });
    show(0);
  }
  var zoom = 1;
  function size(next) {
    zoom = Math.max(0.5, Math.min(4, next));
    var svg = document.querySelector('.studio-diagram svg');
    if (!svg) return;
    svg.style.maxWidth = zoom === 1 ? '' : 'none';
    svg.style.width = (zoom * 100) + '%';
    document.getElementById('studio-at').textContent = Math.round(zoom * 100) + '%';
  }
  if (stack === 'diagram') {
    document.getElementById('studio-out').onclick = function () { size(zoom - 0.25); };
    document.getElementById('studio-in').onclick = function () { size(zoom + 0.25); };
    document.getElementById('studio-fit').onclick = function () { size(1); };
  }
  var boxes = [].slice.call(document.querySelectorAll('.${DIAGRAM_CLASS}'));
  if (!boxes.length) { setTimeout(function () { tell(true, ''); }, 0); return; }
  if (typeof mermaid === 'undefined') { fail('Studio could not load its diagram drawer.'); return; }
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default', maxTextSize: 80000, suppressErrorRendering: true });
  // Mermaid measures its text: in a panel that has no size yet, it would draw an empty box and call it done.
  var sized = new Promise(function (done) {
    (function look() { if (document.documentElement.clientWidth > 0) done(); else setTimeout(look, 50); })();
  });
  // One at a time: Mermaid keeps state between drawings.
  boxes.reduce(function (before, box, i) {
    return before.then(function () { return mermaid.render('studio-diagram-' + i, box.textContent); })
      .then(function (drawn) { box.innerHTML = drawn.svg; });
  }, sized).then(function () { if (stack === 'diagram') size(1); tell(true, ''); }, function (error) { fail(error && error.message || String(error)); });
})();
`
  const nav = stack === 'slides'
    ? `<nav id="studio-nav" aria-label="Slides">${button('studio-prev', 'Previous slide', '&#8592;')}<output id="studio-at"></output>${button('studio-next', 'Next slide', '&#8594;')}</nav>`
    : stack === 'diagram'
      ? `<nav id="studio-nav" aria-label="Zoom">${button('studio-out', 'Zoom out', '&#8722;')}<output id="studio-at">100%</output>${button('studio-in', 'Zoom in', '+')}${button('studio-fit', 'Fit the width', 'Fit')}</nav>`
      : ''
  const holder = stack === 'doc' ? 'doc' : stack === 'diagram' ? 'is-diagram' : 'deck'
  return sealedPage({
    css: CSS,
    body: `<main class="${holder}">\n${html}\n</main>\n${nav}`,
    scripts: [...(hasDiagram(html) ? [scriptSafe(mermaid)] : []), boot],
  }, nonce, options)
}
