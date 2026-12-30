// Wire a request with abort-signal and timeout handling.
// settle: (err, val) => void ; called at most once.
export function wire(req, { signal, timeoutMs = 60000, maxMs = 0, settle }) {
  let done = false;
  let total = null;
  const cleanup = () => {
    if (signal) signal.removeEventListener('abort', onAbort);
    if (total) clearTimeout(total);
  };
  const finish = (err, val) => {
    if (done) return;
    done = true;
    cleanup();
    settle(err, val);
  };
  const onAbort = () => { req.destroy(); finish(new Error('aborted')); };
  if (signal) {
    if (signal.aborted) { onAbort(); return { req, finish, cleanup, isDone: () => done }; }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  req.setTimeout(timeoutMs, () => { req.destroy(); finish(new Error('timeout')); });
  // Inactivity timeouts alone let a slow trickle hold memory forever.
  if (maxMs > 0) total = setTimeout(() => { req.destroy(); finish(new Error('timeout')); }, maxMs);
  return { req, finish, cleanup, isDone: () => done };
}
