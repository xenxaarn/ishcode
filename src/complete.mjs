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
    const hits = fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.name.startsWith(base) && (base.startsWith('.') || !e.name.startsWith('.')))
      .map(e => dir + e.name + (e.isDirectory() ? '/' : ''))
      .sort();
    return [hits, typed];
  } catch { return [[], typed]; }
}
