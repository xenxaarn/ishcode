if (typeof global.AbortController === 'undefined') {
  global.AbortController = class AbortController {
    constructor() {
      this._listeners = [];
      this.signal = {
        aborted: false,
        addEventListener: (type, fn) => {
          if (type === 'abort') this._listeners.push(fn);
        },
        removeEventListener: (type, fn) => {
          this._listeners = this._listeners.filter(f => f !== fn);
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
