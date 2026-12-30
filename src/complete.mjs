import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.mjs';

// readline completer: /commands at the start of a line, @paths anywhere.
export function completeLine(line, commands) {
  if (/^\/[^\s/]*$/.test(line)) return [commands.map(c => '/' + c).filter(c => c.startsWith(line)), line];
  const match = line.match(/(?:^|\s)@([^\s]*)$/);
  if (!match) return [[], line];
  const typed = match[1];
  const dir = typed.slice(0, typed.lastIndexOf('/') + 1), base = typed.slice(dir.length);
  try {
    const root = path.resolve(process.cwd(), (dir || '.').replace(/^~(?=$|\/)/, HOME));
    const hits = [];
    if (fs.opendirSync) {
      const d = fs.opendirSync(root);
      try {
        let e;
        while (hits.length < 100 && (e = d.readSync())) {
          if (!e.name.startsWith(base) || (!base.startsWith('.') && e.name.startsWith('.'))) continue;
          hits.push(dir + e.name + (e.isDirectory() ? '/' : ''));
        }
      } finally { try { d.closeSync(); } catch {} }
    } else {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (hits.length >= 100) break;
        if (!e.name.startsWith(base) || (!base.startsWith('.') && e.name.startsWith('.'))) continue;
        hits.push(dir + e.name + (e.isDirectory() ? '/' : ''));
      }
    }
    return [hits.sort(), typed];
  } catch { return [[], typed]; }
}
