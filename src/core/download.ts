import fs from 'fs';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { runCommand } from './process';

export async function downloadToFile(url: string, destination: string, maxBytes: number): Promise<string> {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(60_000),
    headers: { 'User-Agent': 'melange-updater' },
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed for ${url}: HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error(`Download from ${url} exceeds the ${maxBytes} byte limit.`);
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  let received = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new Error(`Download from ${url} exceeds the ${maxBytes} byte limit.`));
        return;
      }
      callback(null, chunk);
    },
  });

  await pipeline(Readable.fromWeb(response.body as never), limiter, fs.createWriteStream(destination, { mode: 0o600 }));
  return destination;
}

export async function extractTarArchive(archive: string, destination: string): Promise<string> {
  fs.mkdirSync(destination, { recursive: true });
  runCommand('tar', ['-xzf', archive, '-C', destination], {
    timeoutMs: 120_000,
  });
  return destination;
}
