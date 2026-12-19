// Puts the studio icon (Music Editor: the family tile, from project files studio-tools/unify/icons/editor, kept in
// ../build) into the Android and iPhone projects: node scripts/icons.js   (needs Chrome's engine: playwright)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const M = (...p) => path.join(__dirname, '..', ...p);
const ICONS = M('icons');
const AND = M('android', 'app', 'src', 'main', 'res');
const DENS = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
(async () => {
  const b = await chromium.launch(), p = await b.newPage();
  async function render(svgFile, size, out, round, bg) {
    const src = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(ICONS, svgFile)).toString('base64');
    await p.setViewportSize({ width: size, height: size });
    await p.setContent(`<style>html,body{margin:0;background:${bg || 'transparent'}}img{display:block${round ? ';border-radius:50%' : ''}}</style><img src="${src}" width="${size}" height="${size}">`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await p.screenshot({ path: out, omitBackground: !bg });
  }
  for (const [d, k] of Object.entries(DENS)) {
    await render(48 * k < 64 ? 'icon-small.svg' : 'icon.svg', 48 * k, path.join(AND, `mipmap-${d}`, 'ic_launcher.png'));
    await render('icon-maskable.svg', 48 * k, path.join(AND, `mipmap-${d}`, 'ic_launcher_round.png'), true);
    await render('icon-foreground.svg', 108 * k, path.join(AND, `mipmap-${d}`, 'ic_launcher_foreground.png'));
  }
  // the adaptive icon's background: the tile's navy
  const bgXml = path.join(AND, 'values', 'ic_launcher_background.xml');
  if (fs.existsSync(bgXml)) fs.writeFileSync(bgXml, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1A1F33</color>\n</resources>\n');
  // iPhone: one 1024 px picture with no see-through parts
  const ios = M('ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png');
  if (fs.existsSync(path.dirname(ios))) await render('icon-maskable.svg', 1024, ios, false, '#1A1F33');
  // splash screens: keep each file's size, navy, the tile in the middle
  const splash = async f => {
    const buf = fs.readFileSync(f), w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), s = Math.round(Math.min(w, h) * 0.32);
    const src = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(ICONS, 'icon.svg')).toString('base64');
    await p.setViewportSize({ width: w, height: h });
    await p.setContent(`<style>html,body{margin:0;background:#0E1119;width:${w}px;height:${h}px;display:grid;place-items:center}</style><img src="${src}" width="${s}" height="${s}">`);
    await p.screenshot({ path: f });
  };
  for (const d of fs.readdirSync(AND).filter(n => n.startsWith('drawable'))) { const f = path.join(AND, d, 'splash.png'); if (fs.existsSync(f)) await splash(f); }
  const iosSplash = M('ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');
  if (fs.existsSync(iosSplash)) for (const f of fs.readdirSync(iosSplash).filter(n => n.endsWith('.png'))) await splash(path.join(iosSplash, f));
  await b.close();
  console.log('icons: Android and iPhone done');
})();
