// Downloads Electron after `npm ci --ignore-scripts`, with retries (GitHub's release downloads sometimes fail once).
const { execFileSync } = require('child_process');
const path = require('path');
const script = path.join(__dirname, '..', 'node_modules', 'electron', 'install.js');
for (let i = 1; i <= 3; i++) {
  try { execFileSync(process.execPath, [script], { stdio: 'inherit' }); process.exit(0); }
  catch (_) { console.warn(`Electron download failed (try ${i} of 3)`); if (i < 3) execFileSync(process.execPath, ['-e', `setTimeout(() => {}, ${20000 * i})`]); }
}
console.error('Electron could not be downloaded.'); process.exit(1);
