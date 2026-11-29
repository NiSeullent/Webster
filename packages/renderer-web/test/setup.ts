// jsdom does not implement media playback; the renderer only calls these imperatively.
if (typeof window !== 'undefined') {
  Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', { configurable: true, value() {} });
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value() {
      return Promise.resolve();
    },
  });
}
