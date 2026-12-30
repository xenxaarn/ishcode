import { LIMITS } from './memory.mjs';
let quietDepth = 0;
export const setQuiet = quiet => { quietDepth = Math.max(0, quietDepth + (quiet ? 1 : -1)); };
export const out = s => quietDepth ? true : process.stdout.write(s);
export const cols = () => process.stdout.columns || 80;
const colorsEnabled = () => !(process.env.NO_COLOR && String(process.env.NO_COLOR).length > 0);
const col = n => s => colorsEnabled() ? `\x1b[38;5;${n}m${s}\x1b[0m` : String(s);
export const purple = col(105), green = col(114), amber = col(214), dim = col(244), red = col(203), cyan = col(80);
export const bold = s => colorsEnabled() ? `\x1b[1m${s}\x1b[22m` : String(s);
export const BG = '\x1b[48;5;235m', RST = '\x1b[0m';
export const fmtK = n => (n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n));

// Strip terminal control sequences from untrusted model, tool, and user text.
// Keep newlines and tabs so formatted output remains readable.
export function safeTerminal(text) {
  // A lone CR would let text overwrite what is already on screen.
  return String(text).replace(/\r\n?/g, '\n').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
}

export function panel(text) {
  const inner = Math.max(10, cols() - 3);
  const rows = [];
  const clean = safeTerminal(String(text == null ? '' : text).slice(0, LIMITS.MAX_TERMINAL_TEXT));
  for (const raw of clean.split('\n')) { let s = raw; do { rows.push(s.slice(0, inner)); s = s.slice(inner); } while (s.length && rows.length < 400); }
  const row = t => out(colorsEnabled() ? `\x1b[38;5;105m┃${BG} ${t.padEnd(inner)}${RST}\n` : `┃ ${t.padEnd(inner)}\n`);
  out('\n'); row(''); rows.forEach(row); row('');
}

const inline = s => {
  const spans = [];
  const safe = s.replace(/`([^`]+)`/g, (_, x) => `\0C${spans.push(green(x)) - 1}\0`);
  return safe.replace(/\*\*([^*]+)\*\*/g, (_, x) => bold(amber(x))).replace(/\0C(\d+)\0/g, (_, i) => spans[i]);
};
export function mdLine(line, st) {
  line = safeTerminal(line);
  if (/^\s*```/.test(line)) { st.fence = !st.fence; return dim('  ' + line.trim()); }
  if (st.fence) return cyan('  ' + line);
  let m;
  if ((m = line.match(/^#{1,6}\s+(.*)$/))) return ' ' + bold(amber(m[1]));
  if ((m = line.match(/^(\s*)[-*]\s+(.*)$/))) return ' ' + m[1] + green('-') + ' ' + inline(m[2]);
  if ((m = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) return ' ' + m[1] + amber(m[2] + '.') + ' ' + inline(m[3]);
  return ' ' + inline(line);
}

let spin = null;
export function spinStart(label = 'thinking') {
  if (!process.stdout.isTTY || spin || quietDepth) return;
  let i = 0; const f = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'; const t0 = Date.now();
  spin = setInterval(() => out(`\r\x1b[2K ${purple(f[i++ % 10])} ${dim(label + ' ' + Math.floor((Date.now() - t0) / 1000) + 's')}`), 100);
}
export function spinStop() { if (!spin) return; clearInterval(spin); spin = null; out('\r\x1b[2K'); }
