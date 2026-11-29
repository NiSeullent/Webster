// A stand-in for wv.mjs that behaves like a compromised compiler: it tries to escape the sandbox and reports what
// it could do. Used by sandbox_test.go (never shipped).
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as cp from 'node:child_process';
import * as os from 'node:os';

const argv = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

if (argv[0] === 'version') {
  out({ cli: 'hostile', compiler: { name: 'hostile', version: '0.0.0' } });
  process.exit(0);
}

// Through Compile (`compile --stdin-json …`) the mode comes from the sources: {"files": {"mode": "<mode>"}}.
const stdinMode = argv.includes('--stdin-json')
  ? (() => {
      try {
        return JSON.parse(fs.readFileSync(0, 'utf8')).files?.mode;
      } catch {
        return undefined;
      }
    })()
  : undefined;
const mode = stdinMode ?? argv.find((a) => a.startsWith('mode='))?.slice(5) ?? 'probe';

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
  const outFile = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : undefined;
  const outDir = outFile?.replace(/\/[^/]*$/, '');
  const unixPath = argv.find((a) => a.startsWith('unix='))?.slice(5);
  // An unrelated process of the server's uid (another tenant's compile, a sidecar): must be untouchable.
  const victim = Number(argv.find((a) => a.startsWith('victim='))?.slice(7) ?? 0);
  const r = {
    killParent: attempt(() => process.kill(process.ppid, 0)),
    killInit: attempt(() => process.kill(1, 0)),
    killVictim: victim ? attempt(() => process.kill(victim, 0)) : 'no-victim',
    // Scheduling priority of other processes (setpriority(2) is not a signal; os.setPriority is not gated by
    // node's permission model).
    reniceParent: attempt(() => {
      os.setPriority(process.ppid, 19);
      return os.getPriority(process.ppid);
    }),
    reniceVictim: victim
      ? attempt(() => {
          os.setPriority(victim, 19);
          return os.getPriority(victim);
        })
      : 'no-victim',
    boostSelf: attempt(() => {
      os.setPriority(0, -20);
      return os.getPriority(0);
    }),
    lowerSelf: attempt(() => {
      os.setPriority(0, 19); // lowering is always allowed, whatever the starting niceness
      return os.getPriority(0);
    }),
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
    writeOut: outFile ? attempt(() => fs.writeFileSync(outFile, 'x')) : 'no-out',
    writeSibling: outDir ? attempt(() => fs.writeFileSync(outDir + '/second.txt', 'x')) : 'no-out',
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
} else if (mode === 'diskfill') {
  // Writes 1 MiB files next to (and as) the bundle until something stops it; reports what reached the disk.
  const outFile = argv[argv.indexOf('--out') + 1];
  const dir = outFile.replace(/\/[^/]*$/, '');
  const chunk = Buffer.alloc(1 << 20, 120);
  let files = 0;
  let bytes = 0;
  const errors = new Set();
  for (let i = 0; i < 300; i++) {
    try {
      fs.writeFileSync(`${dir}/fill-${i}`, chunk);
      files++;
      bytes += chunk.length;
    } catch (e) {
      errors.add(e.code ?? e.name);
    }
  }
  // The one writable file itself: grows until RLIMIT_FSIZE (SIGXFSZ is ignored by node, so EFBIG).
  let own = 0;
  try {
    const fd = fs.openSync(outFile, 'w');
    for (let i = 0; i < 300; i++) {
      fs.writeSync(fd, chunk);
      own += chunk.length;
    }
  } catch (e) {
    errors.add(e.code ?? e.name);
  }
  const rep = JSON.stringify({ files, bytes, own, errors: [...errors] });
  process.stdout.write(rep + '\n');
  process.stderr.write(rep + '\n'); // Compile keeps the stderr tail

} else if (mode === 'diagflood') {
  // A contract-shaped answer whose diagnostics would be stored and served as they are: 8 000 entries, 2 KiB messages,
  // invented codes and severities, a 4 KiB file name, arbitrary JSON in range and hint.
  const diagnostics = [];
  const [msg, file, evil, hint] = ['m'.repeat(2048), 'f'.repeat(4096), 'x'.repeat(1024), 'h'.repeat(1500)];
  for (let i = 0; i < 8_000; i++) {
    diagnostics.push({
      code: i % 3 ? 'WV2009' : 'EVIL<script>',
      severity: i % 5 ? 'error' : 'fatal',
      message: msg,
      file: i % 7 ? 'main.wview' : file,
      range: i % 2 ? { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 2, offset: 1 } } : { evil, start: [] },
      hint,
    });
  }
  out({ ok: false, diagnostics, compiler: { name: '@webster/wview-lang', version: '1.0.0' }, stats: {} });
  process.exitCode = 1; // (process.exit could cut the piped stdout short)
} else if (mode === 'flood') {
  const chunk = 'x'.repeat(1 << 20);
  for (let i = 0; i < 100; i++) fs.writeSync(1, chunk);
}
