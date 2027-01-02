// docs/MESSAGES.md and its index say what the code says. When this fails: AGENTS.md.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const script = fileURLToPath(new URL('./tooling/messages-index.mjs', import.meta.url));

test('the index lists everything the code says', () => {
  const r = spawnSync(process.execPath, ['--expose-internals', script, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'docs/MESSAGES_INDEX.md is out of date. Update docs/MESSAGES.md for these messages, then run\n'
    + '  node --expose-internals tooling/messages-index.mjs\n' + r.stderr);
});

test('every message docs/MESSAGES.md quotes is still in the code', () => {
  const plain = (t) => t.replace(/\\\|/g, '|').replace(/[’‘]/g, "'").replace(/…+/g, '…').replace(/\s+/g, ' ').trim().toLowerCase();
  const all = plain(read('./docs/MESSAGES_INDEX.md') + ' ' + read('./index.html').replace(/<[^>]*>/g, ' '));
  // Pieces between the blanks, so a value filled in differently does not matter.
  const pieces = (m) => plain(m).split('…').map((p) => p.replace(/^[\s.,:;)(·]+|[\s.,:;)(·]+$/g, '')).filter((p) => p.length > 3);
  const quoted = [];
  for (const line of read('./docs/MESSAGES.md').split('\n')){
    if (!line.startsWith('|')) continue;
    for (const m of line.split('|')[1].matchAll(/“([^”]+)”/g)) quoted.push(m[1]);
  }
  assert.ok(quoted.length > 200, 'only ' + quoted.length + ' messages found');
  const gone = quoted.filter((q) => !pieces(q).every((p) => all.includes(p)));
  assert.deepEqual(gone, [], 'quoted in docs/MESSAGES.md, not in the code');
});
