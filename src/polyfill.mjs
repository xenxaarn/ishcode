// Node 14 (iSH's stock Alpine) has no global AbortController.
if (typeof globalThis.AbortController === 'undefined') {
  globalThis.AbortController = class AbortController {
    constructor() {
      this._listeners = [];
      this.signal = {
        aborted: false,
        addEventListener: (type, fn, opts) => {
          if (type !== 'abort') return;
          if (opts && opts.once) {
            const wrap = () => {
              this.signal.removeEventListener('abort', wrap);
              fn();
            };
            wrap._orig = fn;
            this._listeners.push(wrap);
          } else {
            this._listeners.push(fn);
          }
        },
        removeEventListener: (type, fn) => {
          this._listeners = this._listeners.filter(f => f !== fn && f._orig !== fn);
        }
      };
    }
    abort() {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this._listeners.slice().forEach(fn => fn());
    }
  };
}
