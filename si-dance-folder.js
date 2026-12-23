/* SI Dance Files: the one folder where every studio app saves .dance files and looks for them first
 * (DANCE-FORMAT.md, "Where .dance files live"). For the main process of the desktop apps (Node).
 * The same file is kept in each app; change it in one, copy it to all (master copy: project files studio-tools/unify/kit).
 *
 *   const SIDance = require('./si-dance-folder');
 *   SIDance.dir(app)            -> <Documents>/SI Dance Files (made if missing)
 *   SIDance.list(dir)           -> [{ name, path, folder, size, mtime }] newest first: .dance files in the folder
 *                                  and in folders one level down (a teacher may keep one per class)
 *   SIDance.inside(dir, file)   -> true if file is a .dance file in that folder (check paths that come from a page)
 *
 * Tests point it somewhere else with the environment variable SI_DANCE_DIR (the whole folder path).
 */
'use strict';
const fs = require('fs'), path = require('path');
const NAME = 'SI Dance Files', MAX = 500;
const isDance = n => /\.dance$/i.test(n) && !n.startsWith('.');

function dir(app) {
  const d = process.env.SI_DANCE_DIR || path.join(app.getPath('documents'), NAME);
  try { fs.mkdirSync(d, { recursive: true }); } catch (_) { /* a read-only Documents: saving will say so */ }
  return d;
}

function list(d) {
  const out = [];
  const scan = (folder, sub) => {
    let ents = [];
    try { ents = fs.readdirSync(folder, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (out.length >= MAX) return;
      const p = path.join(folder, e.name);
      if (e.isDirectory() && !sub && !e.name.startsWith('.')) scan(p, e.name);
      else if (e.isFile() && isDance(e.name)) {
        try { const st = fs.statSync(p); out.push({ name: e.name.replace(/\.dance$/i, ''), path: p, folder: sub || '', size: st.size, mtime: st.mtimeMs }); } catch (_) {}
      }
    }
  };
  scan(d, '');
  return out.sort((a, b) => b.mtime - a.mtime);
}

function inside(d, file) {
  if (typeof file !== 'string' || !isDance(path.basename(file))) return false;
  const rel = path.relative(path.resolve(d), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

module.exports = { NAME, dir, list, inside };
