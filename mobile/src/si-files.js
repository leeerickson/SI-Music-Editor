/* SI Files: the "Open a .dance file" window every studio app shows. It lists the shared SI Dance Files folder
 * first (DANCE-FORMAT.md, "Where .dance files live") and has "Look elsewhere…" for files anywhere else.
 * The same file is kept in each app; change it in one, copy it to all (master copy: project files studio-tools/unify/kit).
 * Its look is in si-studio.css (.si-files).
 *
 *   const r = await SIFiles.pick({
 *     list: async () => ({ dir: 'C:\\Users\\…\\SI Dance Files', files: [{ name, path, folder, size, mtime }] }),
 *     title: 'Open a .dance file',          // optional
 *     reveal: () => …,                      // optional: "Show the folder" opens it in Explorer / Finder
 *     allow: { text, run: async () => … },  // optional: a button shown instead of the list (Android: allow the folder once)
 *     note: '…',                            // optional line under the list
 *   });
 *   r = { file }  when a file in the folder was chosen,
 *       { browse: true }  for "Look elsewhere…" (the app opens its usual file picker),
 *       null  when closed.
 */
(function () {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const size = b => b >= 1048576 ? (b / 1048576).toFixed(b >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  function when(ms) {
    if (!ms) return '';
    const d = new Date(ms), now = new Date(), day = 86400000;
    const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ms >= start) return 'Today ' + t;
    if (ms >= start - day) return 'Yesterday ' + t;
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }

  function pick(o) {
    o = o || {};
    return new Promise(resolve => {
      const dlg = document.createElement('dialog');
      dlg.className = 'si-files';
      dlg.setAttribute('aria-label', o.title || 'Open a .dance file');
      dlg.innerHTML = `<div class="si-files-head"><b>${esc(o.title || 'Open a .dance file')}</b><span class="si-files-where" title=""></span></div>
        <input class="si-files-find" type="search" placeholder="Find a file" aria-label="Find a file" hidden>
        <div class="si-files-list" role="listbox" tabindex="0" aria-label="Files in SI Dance Files"><div class="si-files-empty">Looking…</div></div>
        <div class="si-files-note" hidden></div>
        <div class="si-files-acts"><button type="button" class="btn small" data-a="browse">Look elsewhere…</button>${o.reveal ? '<button type="button" class="btn small" data-a="reveal">Show the folder</button>' : ''}<span style="flex:1"></span><button type="button" class="btn small" data-a="cancel">Cancel</button><button type="button" class="btn small primary" data-a="open" disabled>Open</button></div>`;
      document.body.appendChild(dlg);
      const $ = s => dlg.querySelector(s), box = $('.si-files-list'), find = $('.si-files-find'), openBtn = $('[data-a="open"]');
      let files = [], shown = [], sel = -1, done = false;
      const finish = r => { if (done) return; done = true; try { dlg.close(); } catch (_) {} dlg.remove(); resolve(r); };
      if (o.note) { $('.si-files-note').hidden = false; $('.si-files-note').textContent = o.note; }

      function render() {
        const q = find.value.trim().toLowerCase();
        shown = q ? files.filter(f => (f.name + ' ' + (f.folder || '')).toLowerCase().includes(q)) : files;
        if (sel >= shown.length) sel = shown.length - 1;
        if (!files.length) box.innerHTML = '<div class="si-files-empty">No .dance files here yet. A .dance file saved from any SI app lands in this folder. To open one from somewhere else, use <b>Look elsewhere…</b></div>';
        else if (!shown.length) box.innerHTML = '<div class="si-files-empty">No file matches.</div>';
        else box.innerHTML = shown.map((f, i) => `<div class="si-files-row${i === sel ? ' on' : ''}" role="option" aria-selected="${i === sel}" data-i="${i}">
            <span class="si-files-ic" aria-hidden="true"></span><span class="si-files-name">${esc(f.name)}${f.folder ? `<small>${esc(f.folder)}</small>` : ''}</span>
            <span class="si-files-when">${esc(when(f.mtime))}</span><span class="si-files-size">${f.size ? esc(size(f.size)) : ''}</span></div>`).join('');
        openBtn.disabled = sel < 0;
        const on = box.querySelector('.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
      }
      const choose = i => { if (shown[i]) finish({ file: shown[i] }); };

      const mark = () => { box.querySelectorAll('.si-files-row').forEach(r => { const on = +r.dataset.i === sel; r.classList.toggle('on', on); r.setAttribute('aria-selected', on); }); openBtn.disabled = sel < 0; };
      box.addEventListener('click', e => { const r = e.target.closest('.si-files-row'); if (r) { sel = +r.dataset.i; mark(); } });   // no re-draw, so a double-click lands on the same row
      box.addEventListener('dblclick', e => { const r = e.target.closest('.si-files-row'); if (r) choose(+r.dataset.i); });
      dlg.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, Math.min(shown.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1))); mark(); const on = box.querySelector('.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' }); }
        else if (e.key === 'Enter' && sel >= 0 && e.target.tagName !== 'BUTTON') { e.preventDefault(); choose(sel); }
      });
      dlg.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
      find.addEventListener('input', () => { sel = 0; render(); });
      dlg.querySelector('.si-files-acts').addEventListener('click', e => {
        const a = e.target.closest('[data-a]'); if (!a) return;
        if (a.dataset.a === 'browse') finish({ browse: true });
        else if (a.dataset.a === 'cancel') finish(null);
        else if (a.dataset.a === 'open') choose(sel);
        else if (a.dataset.a === 'reveal') o.reveal();
      });

      async function load() {
        try {
          const r = await o.list();
          if (r && r.allow) {   // the folder needs permission first (Android): one button instead of the list
            box.innerHTML = `<div class="si-files-empty">${esc(r.allow.text || 'Allow this app to see the SI Dance Files folder.')}<br><button type="button" class="btn small primary" data-a="allow">${esc(r.allow.label || 'Allow the folder')}</button></div>`;
            box.querySelector('[data-a="allow"]').addEventListener('click', async () => { box.innerHTML = '<div class="si-files-empty">Looking…</div>'; try { await r.allow.run(); } catch (_) {} load(); });
            return;
          }
          files = (r && r.files) || [];
          const w = $('.si-files-where'); w.textContent = 'SI Dance Files'; w.title = (r && r.dir) || '';
          find.hidden = files.length < 8;
          sel = files.length ? 0 : -1;
          render();
          (find.hidden ? box : find).focus();
        } catch (err) { box.innerHTML = `<div class="si-files-empty">The folder couldn't be read (${esc(err && err.message || err)}). Use <b>Look elsewhere…</b></div>`; }
      }
      dlg.showModal();
      load();
    });
  }

  /* Android phones: the SI Dance Files folder through the SIDanceFolder plugin (android/SIDanceFolderPlugin.java).
   * Android lets an app see files other apps saved there only after the person allows the folder once.
   * SIFiles.android() is null anywhere else (iPhone, web, computer). */
  const b64 = async blob => { const u8 = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
  const PART = 3 << 20;   // 3 MB at a time over the bridge
  let plug;
  function android() {
    const C = window.Capacitor;
    if (!C || !C.isNativePlatform || !C.isNativePlatform() || (C.getPlatform && C.getPlatform() !== 'android') || !C.registerPlugin) return null;
    if (!plug) plug = C.registerPlugin('SIDanceFolder');
    const P = plug;
    const allowText = 'Allow this app to see the SI Dance Files folder in your phone\'s Documents. Every SI app saves its .dance files there. The phone asks once: tap "Use this folder", then "Allow".';
    return {
      status: () => P.status().catch(() => ({ allowed: false })),
      allow: () => P.allow(),
      // for SIFiles.pick({ list })
      list: async () => {
        const st = await P.status().catch(() => null);
        if (!st) throw new Error('this version of the app has no folder support');
        if (!st.allowed) return { allow: { text: allowText, label: 'Allow the folder', run: () => P.allow() } };
        const r = await P.list();
        return { dir: 'Documents › ' + (r.name || 'SI Dance Files'), files: r.files || [] };
      },
      // a file from the list, as a File the app can open like any other
      file: async f => {
        const parts = []; let off = 0;
        for (;;) { const r = await P.read({ uri: f.uri, offset: off, length: PART }); const u = unb64(r.data || ''); parts.push(u); off += u.length; if (r.done || !u.length) break; }
        return new File(parts, f.name + '.dance', { type: 'application/zip' });
      },
      // save a .dance into the folder (asks for the folder first if it isn't allowed yet); returns the name used, or null
      save: async (name, blob) => {
        let st = await P.status().catch(() => null); if (!st) return null;
        if (!st.allowed) { st = await P.allow(); if (!st || !st.allowed) return null; }
        const data = new Uint8Array(await blob.arrayBuffer());
        for (let i = 0; i === 0 || i < data.length; i += PART) await P.write({ name, data: await b64(new Blob([data.subarray(i, i + PART)])), append: i > 0 });
        return name;
      }
    };
  }

  window.SIFiles = { pick, when, android };
})();
