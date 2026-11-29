/**
 * Minimal JSON-RPC 2.0 over the LSP base protocol (`Content-Length` framed messages on a byte stream).
 * Hand-rolled to keep the server dependency-free so it can be bundled into the single-file `wv` CLI.
 */
import type { Readable, Writable } from 'node:stream';

export interface Message {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const ErrorCodes = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  ServerNotInitialized: -32002,
  RequestCancelled: -32800,
} as const;

export class ResponseError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** Incremental decoder of framed messages. */
export class MessageReader {
  private buf = Buffer.alloc(0);

  constructor(
    input: Readable,
    private readonly onMessage: (m: Message) => void,
    private readonly onError: (e: Error) => void = () => undefined,
  ) {
    input.on('data', (chunk: Buffer) => this.push(chunk));
  }

  push(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const headerEnd = this.buf.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buf.subarray(0, headerEnd).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        this.onError(new Error('missing Content-Length'));
        this.buf = this.buf.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      if (this.buf.length < headerEnd + 4 + len) return;
      const body = this.buf.subarray(headerEnd + 4, headerEnd + 4 + len).toString('utf8');
      this.buf = this.buf.subarray(headerEnd + 4 + len);
      try {
        this.onMessage(JSON.parse(body) as Message);
      } catch (e) {
        this.onError(e as Error);
      }
    }
  }
}

export class MessageWriter {
  constructor(private readonly output: Writable) {}

  write(m: Message): void {
    const body = Buffer.from(JSON.stringify(m), 'utf8');
    this.output.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.output.write(body);
  }
}
