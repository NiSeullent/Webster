/** A small real JSON-RPC client that drives a language server process over stdio (tests). */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { MessageReader, MessageWriter, type Message } from '../src/jsonrpc.js';

export class TestClient {
  readonly proc: ChildProcessWithoutNullStreams;
  private readonly writer: MessageWriter;
  private next = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly notifications: Message[] = [];
  private waiters: { pred: (m: Message) => boolean; resolve: (m: Message) => void }[] = [];
  stderr = '';

  constructor(cmd: string, args: string[], cwd?: string) {
    this.proc = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    this.writer = new MessageWriter(this.proc.stdin);
    this.proc.stderr.on('data', (d: Buffer) => (this.stderr += d.toString()));
    new MessageReader(this.proc.stdout, (m) => {
      if (m.id !== undefined && m.id !== null && m.method === undefined) {
        const p = this.pending.get(Number(m.id));
        if (!p) return;
        this.pending.delete(Number(m.id));
        if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code }));
        else p.resolve(m.result);
        return;
      }
      this.notifications.push(m);
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(m)) {
          w.resolve(m);
          return false;
        }
        return true;
      });
    });
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.writer.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.writer.write({ jsonrpc: '2.0', method, params });
  }

  waitFor(pred: (m: Message) => boolean, timeoutMs = 10_000): Promise<Message> {
    const hit = this.notifications.find(pred);
    if (hit) {
      this.notifications.splice(this.notifications.indexOf(hit), 1);
      return Promise.resolve(hit);
    }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for notification; stderr: ${this.stderr}`)), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(t);
          this.notifications.splice(this.notifications.indexOf(m), 1);
          resolve(m);
        },
      });
    });
  }

  exited(): Promise<number | null> {
    return new Promise((resolve) => {
      if (this.proc.exitCode !== null) resolve(this.proc.exitCode);
      else this.proc.on('exit', (c) => resolve(c));
    });
  }
}
