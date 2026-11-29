// react-test-renderer prints a deprecation notice on every create(); it is still the executable renderer for RN trees in Node.
const origError = console.error.bind(console);
console.error = (...args: unknown[]): void => {
  if (typeof args[0] === 'string' && args[0].includes('react-test-renderer is deprecated')) return;
  origError(...args);
};
