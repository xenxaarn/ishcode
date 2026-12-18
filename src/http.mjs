// Wire a request with abort-signal and timeout handling.
// settle: (err, val) => void ; called at most once.
export function wire(req, { signal, timeoutMs = 60000, settle }) {
  let done = false;
  const cleanup = () => {
    if (signal) signal.removeEventListener('abort', onAbort);
  };
  const finish = (err, val) => {
    if (done) return;
    done = true;
    cleanup();
    settle(err, val);
  };
  const onAbort = () => { req.destroy(); finish(new Error('aborted')); };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  req.setTimeout(timeoutMs, () => { req.destroy(); finish(new Error('timeout')); });
  return { req, finish, cleanup, isDone: () => done };
}
