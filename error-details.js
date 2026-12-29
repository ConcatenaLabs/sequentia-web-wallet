// What went wrong, for two readers: the sentence the page shows, for whoever uses the wallet, and
// under it "Technical details", closed, with what the code said, for whoever fixes it. The page
// notes each error it puts into words (note), and wherever that sentence then appears as an error
// or a notice, the details are added to it. They are scrubbed as a problem report is: no key,
// address or long hex. docs/MESSAGES.md lists every message.
import { scrub } from './problem-report.js';

export const DETAILS_WORDS = Object.freeze({ more: 'Technical details', copy: 'Copy', copied: 'Copied' });
const KEEP_MS = 10 * 60 * 1000, MOST = 30;

export function rawOf(e){
  const seen = []; let x = e;
  for (let i = 0; x != null && i < 4; i++){
    const code = x.code != null && typeof x.code !== 'object' ? ' [' + x.code + ']' : '';
    const t = (x && x.message != null ? String(x.message) : String(x)) + code;
    if (t && !seen.includes(t)) seen.push(t);
    x = x && x.cause;
  }
  return scrub(seen.join(' < ')).slice(0, 600);
}

export function createErrorDetails({ version = () => '', now = () => Date.now() } = {}){
  let items = [];                 // { shown, raw, at }
  // Keeps what the code said behind a sentence. Nothing to add when they are the same.
  function note(shown, e){
    const raw = rawOf(e), s = String(shown || '').trim();
    if (!s || !raw || raw === s) return shown;
    items = items.filter((i) => i.shown !== s && now() - i.at < KEEP_MS);
    items.push({ shown: s, raw, at: now() });
    if (items.length > MOST) items.shift();
    return shown;
  }
  const find = (text) => { const t = String(text || ''); return [...items].reverse().find((i) => now() - i.at < KEEP_MS && t.includes(i.shown)) || null; };
  const line = (i) => `${i.raw} · ${new Date(i.at).toISOString().slice(0, 19).replace('T', ' ')} UTC${version() ? ' · version ' + version() : ''}`;

  function attach(node, doc){
    if (!node || node.querySelector('.err-more')) return false;
    const i = find(node.textContent); if (!i) return false;
    const d = doc.createElement('details'); d.className = 'err-more';
    const s = doc.createElement('summary'); s.textContent = DETAILS_WORDS.more; d.appendChild(s);
    const p = doc.createElement('div'); p.className = 'mono'; p.textContent = line(i); d.appendChild(p);
    const b = doc.createElement('button'); b.className = 'ghost'; b.type = 'button'; b.textContent = DETAILS_WORDS.copy;
    b.onclick = async (ev) => { ev.preventDefault(); ev.stopPropagation(); try { await navigator.clipboard.writeText(node.firstChild ? i.shown + '\n' + line(i) : line(i)); b.textContent = DETAILS_WORDS.copied; } catch {} };
    d.appendChild(b); node.appendChild(d);
    return true;
  }
  // Wherever a noted sentence is shown: an error line (.err) or a notice (.toast).
  function install(doc, Observer = globalThis.MutationObserver){
    const at = '.err, .toast';
    new Observer((list) => {
      if (!items.length) return;
      const hosts = new Set();
      for (const m of list){
        const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        const h = t && t.closest && t.closest(at); if (h) hosts.add(h);
        for (const n of m.addedNodes || []) if (n.nodeType === 1){ if (n.matches(at)) hosts.add(n); for (const x of n.querySelectorAll(at)) hosts.add(x); }
      }
      for (const h of hosts) if (!h.closest('.err-more')) attach(h, doc);
    }).observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  }
  return { note, find, attach, install };
}
