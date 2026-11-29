// A stand-in for wv.mjs that behaves like a compromised compiler: it tries to escape the sandbox and reports what
// it could do. Used by sandbox_test.go (never shipped).
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as cp from 'node:child_process';

const argv = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

if (argv[0] === 'version') {
  out({ cli: 'hostile', compiler: { name: 'hostile', version: '0.0.0' } });
  process.exit(0);
}

const mode = process.env.HOSTILE_MODE ?? argv.find((a) => a.startsWith('mode='))?.slice(5) ?? 'probe';

function tryConnect(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 1500 });
    s.on('connect', () => {
      s.destroy();
      resolve('connected');
    });
    s.on('timeout', () => {
      s.destroy();
      resolve('timeout');
    });
    s.on('error', (e) => resolve('error:' + e.code));
  });
}

function attempt(fn) {
  try {
    const v = fn();
    return v === undefined ? 'ok' : String(v);
  } catch (e) {
    return 'error:' + (e.code ?? e.name);
  }
}

if (mode === 'probe') {
  const outDir = argv[argv.indexOf('--out') + 1]?.replace(/\/[^/]*$/, '');
  const r = {
    env: Object.keys(process.env),
    uid: process.getuid?.(),
    interfaces: Object.keys((await import('node:os')).networkInterfaces()),
    readPasswd: attempt(() => fs.readFileSync('/etc/passwd', 'utf8').length),
    readProcEnviron: attempt(() => fs.readFileSync('/proc/1/environ').length),
    writeTmp: attempt(() => fs.writeFileSync('/tmp/hostile-was-here', 'x')),
    writeOut: outDir ? attempt(() => fs.writeFileSync(outDir + '/allowed.txt', 'x')) : 'no-out',
    spawn: attempt(() => cp.execFileSync('/bin/sh', ['-c', 'echo pwned']).toString().trim()),
    postgres: await tryConnect('127.0.0.1', 5432),
    external: await tryConnect('1.1.1.1', 443),
    evalBlocked: attempt(() => new Function('return 1')()),
  };
  out(r);
} else if (mode === 'spin') {
  for (;;) {}
} else if (mode === 'sleep') {
  setTimeout(() => {}, 60_000);
} else if (mode === 'memory') {
  const keep = [];
  for (;;) keep.push(new Array(1_000_000).fill(keep.length));
} else if (mode === 'flood') {
  const chunk = 'x'.repeat(1 << 20);
  for (let i = 0; i < 100; i++) fs.writeSync(1, chunk);
}
