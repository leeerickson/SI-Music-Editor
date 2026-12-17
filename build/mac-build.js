// Builds the Mac app. With MAC_SIGN=1 and a Developer ID certificate in a keychain, it is signed with the hardened runtime and,
// with an App Store Connect API key (APPLE_API_KEY file, APPLE_API_KEY_ID, APPLE_API_ISSUER) or an Apple ID
// (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID), notarized by Apple and stapled.
// Without them it is ad-hoc signed as before (Gatekeeper then asks the user to "Open Anyway").
// The workflow passes these empty when signing isn't set up; electron-builder would read an empty CSC_LINK as a path.
for (const k of ['MAC_SIGN', 'CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) if (!process.env[k]) delete process.env[k];
const signed = !!(process.env.MAC_SIGN || process.env.CSC_LINK);
process.env.CSC_IDENTITY_AUTO_DISCOVERY = signed ? 'true' : 'false';
if (process.env.APPLE_TEAM_ID && !signed) {
  const missing = ['MACOS_CERT_P12', 'MACOS_CERT_PASSWORD', 'APPLE_API_KEY_P8', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER_ID'];
  console.error(`Apple signing is switched on (APPLE_TEAM_ID is set) but there's no certificate to sign with. Check that these repository secrets exist with exactly these names: ${missing.join(', ')}.`);
  process.exit(1);
}
const builder = require('electron-builder');
const pkg = require('../package.json');
const mac = { ...pkg.build.mac, identity: '-' }; // ad-hoc unless signing (kept out of package.json, which electron-builder also reads)
if (signed) {
  delete mac.identity; // find the Developer ID Application certificate in the keychain
  Object.assign(mac, {
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
  });
  if (!process.env.APPLE_ID && !process.env.APPLE_API_KEY) mac.notarize = false;
}
const notarize = process.env.APPLE_API_KEY ? 'notarized with the App Store Connect API key' : process.env.APPLE_ID ? 'notarized with the Apple ID' : 'not notarized (no API key or Apple ID)';
console.log(signed ? `Mac build: signed, ${notarize}` : 'Mac build: unsigned (ad-hoc)');
builder.build({ targets: builder.Platform.MAC.createTarget(), publish: 'never', config: { ...pkg.build, mac } })
  .catch(err => { console.error(err); process.exit(1); });
