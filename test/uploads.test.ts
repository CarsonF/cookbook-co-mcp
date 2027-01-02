import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { after, before, describe, it } from 'node:test';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const DAY = 24 * 60 * 60 * 1000;

describe('uploads', { timeout: 20_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cookbook-uploads-'));
  let modules: Modules;
  let uploads: import('../src/files/uploads.ts').Uploads;
  let server: ReturnType<typeof createServer>;

  before(async () => {
    modules = await loadModules();
    server = createServer((req, res) => {
      void modules.receiveUpload(req, res, uploads, req.url!.slice('/uploads/'.length));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    uploads = modules.createUploads({ dir, url, keep: DAY });
  });
  after(() => void server.close());

  const send = (url: string, body: Uint8Array<ArrayBuffer>) => fetch(url, { method: 'PUT', body });

  it('stores an image once and resolves its source', async () => {
    const link = await uploads.createLink();
    await assert.rejects(uploads.resolve(link.source), /not sent yet/);
    const res = await send(link.url, PNG);
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { source: link.source, type: 'png', bytes: PNG.length });
    const path = await modules.resolveSource(uploads, link.source);
    assert.deepEqual(readFileSync(path), PNG);
    assert.equal((await send(link.url, PNG)).status, 404);
  });

  it('accepts a .cookbook file', async () => {
    const link = await uploads.createLink();
    const file = modules.encodeCookbookFile(
      { name: 'Soup', category: [], instructions: [], ingredients: [] } as never,
      [],
    );
    const res = await send(link.url, new Uint8Array(file));
    assert.equal(((await res.json()) as { type: string }).type, 'cookbook');
  });

  it('refuses other files and lets the link be used again', async () => {
    const link = await uploads.createLink();
    assert.equal((await send(link.url, Buffer.from('hello'))).status, 422);
    assert.equal((await send(link.url, PNG)).status, 201);
  });

  it('refuses a file over the limit, with or without a declared length', async () => {
    const link = await uploads.createLink();
    const big = Buffer.alloc(modules.MAX_UPLOAD_BYTES + 1);
    for (const headers of [{ 'content-length': big.length }, { 'transfer-encoding': 'chunked' }]) {
      const status = await new Promise((resolve, reject) => {
        const req = request(link.url, { method: 'PUT', headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.once('error', reject);
        // the last byte stays unsent, so the reply must come before the body ends
        if ('content-length' in headers) req.flushHeaders();
        else req.write(big);
      });
      assert.equal(status, 413);
    }
    assert.equal((await send(link.url, PNG)).status, 201);
  });

  it('refuses unknown tokens and other methods', async () => {
    const { url } = await uploads.createLink();
    assert.equal((await send(`${url}x`, PNG)).status, 404);
    assert.equal((await fetch(url)).status, 405);
  });

  it('refuses a source that is not a token', async () => {
    await assert.rejects(uploads.resolve('upload:../../etc/passwd'), /No uploaded file/);
  });

  it('expires old uploads but leaves other files alone', async () => {
    const link = await uploads.createLink();
    await send(link.url, PNG);
    const path = await uploads.resolve(link.source);
    const other = join(dir, 'notes.txt');
    writeFileSync(other, '');
    const old = new Date(Date.now() - 2 * DAY);
    utimesSync(path, old, old);
    utimesSync(other, old, old);
    await assert.rejects(uploads.resolve(link.source), /expired/);
    await uploads.createLink();
    const files = readdirSync(dir);
    assert.ok(files.includes('notes.txt'));
    assert.ok(!files.includes(link.source.slice('upload:'.length)));
  });

  it('points an unreadable path at upload_file only when uploads are on', async () => {
    await assert.rejects(modules.resolveSource(uploads, '/nope/a.jpg'), /upload_file/);
    assert.equal(await modules.resolveSource(undefined, '/nope/a.jpg'), '/nope/a.jpg');
    await assert.rejects(modules.resolveSource(undefined, 'upload:x'), /not enabled/);
  });
});

type Modules = typeof import('../src/files/uploads.ts') &
  Pick<typeof import('../src/server/upload-route.ts'), 'receiveUpload'> &
  Pick<typeof import('../src/api/index.ts'), 'encodeCookbookFile'>;

async function loadModules() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export * from './src/files/uploads.js';
        export { receiveUpload } from './src/server/upload-route.js';
        export { encodeCookbookFile } from './src/api/index.js';`,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    packages: 'external',
  });
  const file = join(mkdtempSync(join(root, 'node_modules', '.uploads-test-')), 'bundle.mjs');
  writeFileSync(file, outputFiles[0].text);
  return (await import(file)) as Modules;
}
