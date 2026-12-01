import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import { downloadToFile } from '../src/core/download';

const servers: http.Server[] = [];
const files: string[] = [];

async function serve(handler: http.RequestListener): Promise<{ url: string; server: http.Server }> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}/asset`, server };
}

function destination(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'melange-download-test-'));
  const file = path.join(dir, 'asset');
  files.push(file);
  return file;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const file of files.splice(0)) fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

describe('downloadToFile', () => {
  it('streams a successful download to disk', async () => {
    const { url } = await serve((_request, response) => {
      response.writeHead(200, { 'content-length': '4' });
      response.end('data');
    });
    const file = destination();
    await expect(downloadToFile(url, file, 100)).resolves.toBe(file);
    expect(fs.readFileSync(file, 'utf8')).toBe('data');
  });

  it('rejects responses over the configured limit', async () => {
    const { url } = await serve((_request, response) => {
      response.writeHead(200);
      response.end('too-large');
    });
    await expect(downloadToFile(url, destination(), 4)).rejects.toThrow('exceeds');
  });

  it('rejects non-success statuses', async () => {
    const { url } = await serve((_request, response) => {
      response.writeHead(404);
      response.end('missing');
    });
    await expect(downloadToFile(url, destination(), 100)).rejects.toThrow('HTTP 404');
  });
});
