/* SI Music Editor: tooltips. Any element with a title (or data-tip) gets a styled tip after a short hover or on
 * keyboard focus, instead of the system's plain one. A key in brackets at the end of the text, like "(Ctrl Z)",
 * is shown as keys. Titles the app changes later are picked up the next time the pointer comes. */
(function () {
  'use strict';
  const tip = document.createElement('div'); tip.className = 'tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(tip));
  let timer = 0, cur = null;
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const KEY = /\s*\(((?:Ctrl|Cmd|Shift|Alt)\b[^()]*|[A-Z0-9]|Space|Esc|Enter|Delete|Home|End)\)\s*\.?$/;
  function textOf(el) {
    if (el.hasAttribute('title')) { const t = el.getAttribute('title'); el.removeAttribute('title'); if (t) el.dataset.tip = t; }
    return el.dataset.tip || '';
  }
  function html(t) {
    const m = KEY.exec(t); if (!m) return esc(t);
    const keys = m[1].split(/\s+/).map(k => `<kbd>${esc(k)}</kbd>`).join('');
    return `${esc(t.slice(0, m.index))}<span class="tip-keys">${keys}</span>`;
  }
  function show(el) {
    if (!el.isConnected || el.closest('[hidden]')) return;
    const t = textOf(el); if (!t) return;
    tip.innerHTML = html(t); tip.hidden = false; tip.classList.remove('in');
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, vw = innerWidth, vh = innerHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.bottom + 8, below = true;
    if (y + h > vh - 6) { y = r.top - h - 8; below = false; }
    x = Math.max(8, Math.min(vw - w - 8, x));
    tip.style.left = x + 'px'; tip.style.top = Math.max(6, y) + 'px';
    tip.style.setProperty('--arrow', `${Math.max(10, Math.min(w - 10, r.left + r.width / 2 - x))}px`);
    tip.classList.toggle('above', !below);
    requestAnimationFrame(() => tip.classList.add('in'));
  }
  function hide() { clearTimeout(timer); timer = 0; cur = null; tip.hidden = true; tip.classList.remove('in'); }
  function arm(el, wait) {
    if (el === cur) return;
    hide(); if (!el) return;
    textOf(el); if (!el.dataset.tip) return;
    cur = el; timer = setTimeout(() => show(el), wait);
  }
  document.addEventListener('pointerover', e => arm(e.target.closest && e.target.closest('[title],[data-tip]'), 450));
  document.addEventListener('focusin', e => { if (e.target.matches && e.target.matches(':focus-visible')) arm(e.target.closest('[title],[data-tip]'), 250); });
  document.addEventListener('focusout', hide);
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'scroll']) document.addEventListener(ev, hide, true);
  window.addEventListener('blur', hide);
  // a title already showing that the app changed (the undo button, the speed): keep the tip up to date
  new MutationObserver(ms => { for (const m of ms) if (m.target === cur && m.attributeName === 'title' && !tip.hidden) show(cur); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['title'], subtree: true });
  window.Tips = { hide };
})();
