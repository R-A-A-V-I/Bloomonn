import { connect } from 'node:net';
import type { Readable } from 'node:stream';

export type ScanResult = { clean: true } | { clean: false; signature: string };

export interface Scanner {
  scan(stream: Readable): Promise<ScanResult>;
}

export class ScannerUnavailableError extends Error {
  constructor(reason: string) {
    super(`Malware scanner unavailable: ${reason}`);
    this.name = 'ScannerUnavailableError';
  }
}

const CHUNK = 64 * 1024;

/**
 * ClamAV clamd client using the INSTREAM command: the file is streamed in length-prefixed chunks
 * and clamd answers `stream: OK` or `stream: <Signature> FOUND`.
 */
export class ClamdScanner implements Scanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 60_000,
  ) {}

  static fromAddress(address: string): ClamdScanner {
    const colon = address.lastIndexOf(':');
    return new ClamdScanner(address.slice(0, colon), Number(address.slice(colon + 1)));
  }

  scan(stream: Readable): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      let reply = '';
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        stream.destroy();
        fn();
      };
      socket.setTimeout(this.timeoutMs, () =>
        finish(() => reject(new ScannerUnavailableError('timed out'))),
      );
      socket.on('error', (error) =>
        finish(() => reject(new ScannerUnavailableError(error.message))),
      );
      socket.on('data', (data: Buffer) => {
        reply += data.toString('utf8');
      });
      socket.on('end', () =>
        finish(() => {
          const text = reply.replace(/\0/g, '').trim();
          if (text === 'stream: OK') return resolve({ clean: true });
          const found = /^stream: (.+) FOUND$/.exec(text);
          if (found?.[1]) return resolve({ clean: false, signature: found[1] });
          reject(new ScannerUnavailableError('unexpected reply'));
        }),
      );
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        const send = (chunk: Buffer) => {
          for (let offset = 0; offset < chunk.length; offset += CHUNK) {
            const part = chunk.subarray(offset, offset + CHUNK);
            const size = Buffer.alloc(4);
            size.writeUInt32BE(part.length);
            if (!socket.write(Buffer.concat([size, part]))) stream.pause();
          }
        };
        socket.on('drain', () => stream.resume());
        stream.on('data', (chunk: Buffer | string) => send(Buffer.from(chunk)));
        stream.on('error', (error) =>
          finish(() => reject(new ScannerUnavailableError(`read failed: ${error.message}`))),
        );
        stream.on('end', () => socket.write(Buffer.alloc(4)));
      });
    });
  }
}
