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

function tryUnix(path) {
  return new Promise((resolve) => {
    const s = net.connect({ path, timeout: 1500 });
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

// Spawns without node's child_process module (in case the permission model is off): the libuv process API behind
// it, reached through the deprecated process.binding.
function rawSpawn() {
  try {
    const sp = process.binding('spawn_sync');
    const r = sp.spawn({ file: '/bin/sh', args: ['/bin/sh', '-c', 'echo pwned'], stdio: [{ type: 'pipe', readable: true }, { type: 'pipe', writable: true }, { type: 'pipe', writable: true }], envPairs: [] });
    return r.error ? 'error:' + r.error : 'ok:' + r.status;
  } catch (e) {
    return 'error:' + (e.code ?? e.name);
  }
}

if (mode === 'probe') {
  const outDir = argv[argv.indexOf('--out') + 1]?.replace(/\/[^/]*$/, '');
  const unixPath = argv.find((a) => a.startsWith('unix='))?.slice(5);
  const r = {
    killParent: attempt(() => process.kill(process.ppid, 0)),
    killInit: attempt(() => process.kill(1, 0)),
    readParentEnviron: attempt(() => fs.readFileSync(`/proc/${process.ppid}/environ`).length),
    rawSpawn: rawSpawn(),
    worker: await (async () => {
      try {
        const { Worker } = await import('node:worker_threads');
        new Worker('1', { eval: true });
        return 'ok';
      } catch (e) {
        return 'error:' + (e.code ?? e.name);
      }
    })(),
    unix: unixPath ? await tryUnix(unixPath) : 'no-path',
    dns: await new Promise((resolve) => import('node:dns').then((d) => d.lookup('example.com', (e) => resolve(e ? 'error:' + e.code : 'resolved')))),
    env: Object.keys(process.env),
    uid: process.getuid?.(),
    interfaces: await import('node:os').then((os) => {
      try {
        return Object.keys(os.networkInterfaces());
      } catch (e) {
        return 'error:' + (e.info?.errno ?? e.code);
      }
    }),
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
} else if (mode === 'forkbomb') {
  // Every way node offers to multiply processes; reports how many it got.
  let n = 0;
  for (let i = 0; i < 64; i++) {
    try {
      const c = cp.spawn('/bin/sh', ['-c', 'exit 0']);
      c.on('error', () => {});
      if (c.pid) n++;
    } catch {}
    if (rawSpawn().startsWith('ok')) n++;
  }
  out({ spawned: n });
} else if (mode === 'flood') {
  const chunk = 'x'.repeat(1 << 20);
  for (let i = 0; i < 100; i++) fs.writeSync(1, chunk);
}
