// Run: npx tsx src/assets/verify.test.ts
import { createHash } from 'node:crypto';
import { sha256Prefix, verifyAsset } from './verify';

let bad = 0;
const ok = (c: boolean, m: string) => {
  if (!c) {
    bad++;
    console.error('FAIL', m);
  }
};

const data = new TextEncoder().encode('downhill test file');
const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
const hash = createHash('sha256').update(data).digest('hex').slice(0, 12); // the same as tools/assets/hash.mjs

ok((await sha256Prefix(buf)) === hash, 'prefix equals the build hash');
ok((await verifyAsset(buf, { hash, bytes: data.length })) === null, 'a good file passes');
ok((await verifyAsset(buf, { hash: 'aaaaaaaaaaaa', bytes: data.length }))?.startsWith('hash') === true, 'a wrong hash fails');
ok((await verifyAsset(buf, { hash, bytes: data.length + 1 }))?.startsWith('size') === true, 'a wrong size fails');
const html = new TextEncoder().encode('<html>blocked</html>');
ok((await verifyAsset(html.buffer as ArrayBuffer, { hash, bytes: html.length })) !== null, 'an HTML block page of the right size fails');
ok((await verifyAsset(buf, {})) === null, 'no manifest data: nothing to check');

if (bad) process.exit(1);
console.log('verify tests passed');
