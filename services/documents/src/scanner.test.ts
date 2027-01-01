import { createServer, type Server } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { ClamdScanner, ScannerUnavailableError } from './scanner.js';

let server: Server | undefined;

/** Speaks clamd's INSTREAM protocol: collects chunks until a zero-length chunk, then answers. */
function fakeClamd(answer: (file: Buffer) => string): Promise<number> {
  return new Promise((resolve) => {
    server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on('data', (data: Buffer) => {
        buffer = Buffer.concat([buffer, data]);
        const command = 'zINSTREAM\0';
        if (buffer.length < command.length) return;
        expect(buffer.subarray(0, command.length).toString()).toBe(command);
        let offset = command.length;
        const parts: Buffer[] = [];
        while (buffer.length >= offset + 4) {
          const size = buffer.readUInt32BE(offset);
          if (size === 0) {
            socket.end(`stream: ${answer(Buffer.concat(parts))}\0`);
            return;
          }
          if (buffer.length < offset + 4 + size) return;
          parts.push(buffer.subarray(offset + 4, offset + 4 + size));
          offset += 4 + size;
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server?.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

afterEach(
  () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())),
);

describe('ClamdScanner', () => {
  it('streams the whole file and reports a clean result', async () => {
    let received = 0;
    const port = await fakeClamd((file) => {
      received = file.length;
      return 'OK';
    });
    const file = Buffer.alloc(200_000, 7);
    const result = await new ClamdScanner('127.0.0.1', port).scan(Readable.from([file]));
    expect(result).toEqual({ clean: true });
    expect(received).toBe(200_000);
  });

  it('reports the signature of an infected file', async () => {
    const port = await fakeClamd(() => 'Eicar-Test-Signature FOUND');
    const result = await new ClamdScanner('127.0.0.1', port).scan(
      Readable.from([Buffer.from('x')]),
    );
    expect(result).toEqual({ clean: false, signature: 'Eicar-Test-Signature' });
  });

  it('fails safe when clamd is unreachable', async () => {
    const port = await fakeClamd(() => 'OK');
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    await expect(
      new ClamdScanner('127.0.0.1', port, 1_000).scan(Readable.from([Buffer.from('x')])),
    ).rejects.toBeInstanceOf(ScannerUnavailableError);
  });
});
