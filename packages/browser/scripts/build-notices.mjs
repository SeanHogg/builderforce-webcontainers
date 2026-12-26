// Write THIRD_PARTY_NOTICES from what build-sw.mjs and build-launcher.mjs bundled; npm publishes it (package.json `files`).
import { writeFileSync } from 'node:fs';
import { NOTICES_FILE, noticesText, recordedFiles } from './lib/thirdPartyNotices.mjs';

const text = noticesText(recordedFiles());
writeFileSync(NOTICES_FILE, text);
console.log(`${NOTICES_FILE}: ${(Buffer.byteLength(text) / 1024).toFixed(0)} KiB`);
