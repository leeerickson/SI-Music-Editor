/* SI Music Editor on a phone: what the desktop window has that a phone doesn't.
 *  - a menu (the desktop menu bar's commands) behind the ⋯ button in the header
 *  - two fingers on the counts: pinch to zoom, slide to scroll; double tap plays from that beat
 *  - words that talk about a computer, a mouse or keys say what to tap instead
 *  - a sheet that asks for a project's song (an iPhone only opens the file picker straight from a tap)
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const sme = window.sme;
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ---------- words ----------
  const setHTML = (sel, html) => { const el = document.querySelector(sel); if (el) el.innerHTML = html; };
  setHTML('#drop h1', 'Open a song');
  { const b = $('btnOpen2'), p = b && b.parentNode;
    if (p) { b.textContent = 'Pick one from your phone'; b.classList.add('phone-pick'); p.textContent = 'MP3, WAV, FLAC, M4A and most other music files.'; p.prepend(b); } }
  setHTML('#drop .steps li:nth-child(2) div', '<b>Check the counts.</b> Play along. If the 1 is off, tap the real 1 and press <b>This is the 1</b>.');
  setHTML('#drop .steps li:nth-child(3) div', '<b>Cut, move or repeat 8-counts.</b> Drag a finger across the counts to pick them. The joins are made for you, on the beat.');
  { const h = $('fixHint'); if (h) h.textContent = 'Tap a beat to pick it. Every count of 8 is a coloured block; the 1s are the tall lines. Pinch to zoom, slide two fingers to scroll.'; }
  // "click a beat" → "tap a beat", also in words the editor writes later (not the count-along click itself)
  const CLICK = /\b([Cc])lick (a |where |to |that |the real |on )/g;
  const tapWords = root => {
    if (!root) return;
    const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = it.nextNode(); n; n = it.nextNode()) if (CLICK.test(n.data)) { CLICK.lastIndex = 0; n.data = n.data.replace(CLICK, (m, c, w) => (c === 'C' ? 'Tap ' : 'tap ') + w); }
  };
  tapWords(document.body);
  new MutationObserver(recs => { for (const r of recs) { if (r.type === 'characterData') tapWords(r.target.parentNode || r.target); else r.addedNodes.forEach(n => (n.nodeType === 1 || n.nodeType === 3) && tapWords(n.nodeType === 3 ? n.parentNode : n)); } })
    .observe(document.body, { subtree: true, childList: true, characterData: true });
  // the Large transcriber is the computer version's (it's 1.5 GB); lyrics still come from the internet
  const lyrNote = document.createElement('p'); lyrNote.className = 'muted phone-note';
  lyrNote.textContent = 'Writing down the words from the singing needs the computer version of SI Music Editor. On the phone, lyrics come from the internet once the song is found.';
  { const tx = $('lyrTx'); if (tx && tx.parentNode) tx.parentNode.insertBefore(lyrNote, tx); }

  // ---------- layout: the counts and the play controls stay at the top; short names for the step bar ----------
  { const lane = document.querySelector('#editor > .lane'), row = $('btnPlay') && $('btnPlay').closest('.row');
    if (lane && row) {
      const st = document.createElement('div'); st.className = 'phone-stick'; lane.parentNode.insertBefore(st, lane); st.appendChild(lane); st.appendChild(row);
      // scrolling something into view (a tap on a hidden button, the editor's own scrollIntoView) stops below the
      // pinned counts and above the step bar
      const main = $('main');
      new ResizeObserver(() => { main.style.setProperty('--lane-h', lane.offsetHeight + 'px'); main.style.setProperty('--stick-h', st.offsetHeight + 'px'); }).observe(st);
    } }
  for (const [tab, name] of [['song', 'Song'], ['sound', 'Sound']]) {
    const b = document.querySelector(`#tabs [data-tab="${tab}"]`);
    if (b) for (const n of [...b.childNodes]) if (n.nodeType === 3 && n.textContent.trim()) n.textContent = name;
  }

  // ---------- the menu ----------
  const ITEMS = [
    ['open', 'Open a song or project', 'i-folder-open'],
    ['save-project', 'Save the project'],
    ['save-mp3', 'Save as MP3'],
    ['save-dance', 'Save as .dance'],
    ['export-counts', 'Save the counts as text'],
    null,
    ['undo', 'Undo'], ['redo', 'Redo'],
    ['zoom-in', 'Zoom in'], ['zoom-out', 'Zoom out'], ['zoom-all', 'Show the whole song'],
    null,
    ['reanalyse', 'Map the beats again'],
    ['original', 'Back to the original song'],
    null,
    ['check-updates', 'Check for updates'],
    ['about', 'About SI Music Editor'],
  ];
  const top = document.querySelector('header.top');
  const menuBtn = document.createElement('button');
  menuBtn.className = 'btn icon phone-menu-btn'; menuBtn.id = 'phoneMenuBtn'; menuBtn.setAttribute('aria-label', 'Menu');
  menuBtn.innerHTML = '<span></span><span></span><span></span>';
  top.appendChild(menuBtn);
  const sheet = document.createElement('div'); sheet.className = 'phone-sheet'; sheet.id = 'phoneMenu'; sheet.hidden = true;
  sheet.innerHTML = `<div class="phone-sheet-card" role="menu"><div class="phone-sheet-grip"></div>${ITEMS.map(it => it ? `<button role="menuitem" data-cmd="${it[0]}">${esc(it[1])}</button>` : '<hr>').join('')}</div>`;
  document.body.appendChild(sheet);
  const close = () => { sheet.classList.remove('in'); setTimeout(() => { sheet.hidden = true; }, 200); };
  menuBtn.onclick = () => { sheet.hidden = false; requestAnimationFrame(() => sheet.classList.add('in')); };
  sheet.addEventListener('click', e => {
    const b = e.target.closest('button[data-cmd]');
    if (!b) { if (e.target === sheet) close(); return; }
    const cmd = b.dataset.cmd;
    if (cmd === 'open') { close(); $('btnOpen').click(); return; }   // the file picker must open on this tap
    close();
    if (cmd === 'about') { about(); return; }
    sme.menu(cmd);
  });
  async function about() {
    const i = await sme.info();
    askSheet(`<b>SI Music Editor ${esc(i.version)}</b><br><span class="muted">${esc(i.build)} · ${esc(i.platform)}</span>
      <p class="muted">Beat mapping: Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024), MIT licence. GPL-3.0.</p>`, [{ label: 'OK' }]);
  }
  /** A small sheet with a message and buttons. Each button: { label, primary, fn } (fn runs on the tap itself). */
  function askSheet(html, buttons) {
    return new Promise(resolve => {
      const s = document.createElement('div'); s.className = 'phone-sheet in'; s.innerHTML = `<div class="phone-sheet-card ask"><div class="ask-text">${html}</div><div class="ask-acts"></div></div>`;
      const acts = s.querySelector('.ask-acts');
      for (const b of buttons) {
        const el = document.createElement('button'); el.className = 'btn' + (b.primary ? ' primary' : ''); el.textContent = b.label;
        el.onclick = () => { const v = b.fn ? b.fn() : null; s.remove(); resolve(v); };
        acts.appendChild(el);
      }
      document.body.appendChild(s);
    });
  }
  window.smePhoneUI = {
    askSheet,
    // a project's song: the phone can't look next to the project, so the teacher picks it (on the button's tap)
    askForSong: name => askSheet(`<b>Where is ${esc(name || 'the song')}?</b><p class="muted">The project keeps the counts and edits, not the music. Pick the same song from your phone.</p>`,
      [{ label: 'Cancel', fn: () => null }, { label: 'Pick the song', primary: true, fn: () => sme.phone.pick('audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.aif,.aiff') }]).then(v => v),
  };

  // ---------- two fingers on the counts ----------
  const cv = $('cv');
  let pinch = null, lastTap = { t: 0, x: 0 };
  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const midX = (a, b) => (a.clientX + b.clientX) / 2;
  cv.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      // the first finger had started a pick or a drag: drop it
      window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
      pinch = { d: dist(e.touches[0], e.touches[1]), x: midX(e.touches[0], e.touches[1]) };
      e.preventDefault();
    } else if (e.touches.length === 1) {
      const t = e.touches[0], now = performance.now();
      if (now - lastTap.t < 320 && Math.abs(t.clientX - lastTap.x) < 30) {
        lastTap.t = 0; synthetic = now;
        cv.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: t.clientX, clientY: t.clientY }));
      } else lastTap = { t: now, x: t.clientX };
    }
  }, { passive: false });
  let synthetic = 0;
  // the browser's own double tap (where it sends one) would play twice
  cv.addEventListener('dblclick', e => { if (e.isTrusted && performance.now() - synthetic < 600) e.stopImmediatePropagation(); }, true);
  cv.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length < 2) return;
    e.preventDefault();
    const d = dist(e.touches[0], e.touches[1]), x = midX(e.touches[0], e.touches[1]);
    if (d / pinch.d > 1.3) { $('btnZoomIn').click(); pinch.d = d; }
    else if (d / pinch.d < 0.77) { $('btnZoomOut').click(); pinch.d = d; }
    const dx = pinch.x - x;
    if (Math.abs(dx) > 1) { cv.dispatchEvent(new WheelEvent('wheel', { deltaX: dx, deltaY: 0, bubbles: true, cancelable: true })); pinch.x = x; }
  }, { passive: false });
  cv.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });

  // ---------- the bottom bar shows which step is open; the page scrolls to the top on a new tab ----------
  document.getElementById('tabs').addEventListener('click', e => {
    if (e.target.closest('button[role=tab]')) { const m = $('main'), page = document.querySelector('.tab-page:not([hidden])'); if (m && page) m.scrollTo({ top: Math.max(0, page.offsetTop - m.clientHeight * 0.45), behavior: 'smooth' }); }
  });
})();
