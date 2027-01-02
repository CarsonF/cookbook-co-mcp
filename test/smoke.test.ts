import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const BUNDLE = new URL('../dist/cookbook-mcp.js', import.meta.url).pathname;
const PROTOCOL = '2026-07-28';
const READ_TOOLS = 10;
const ALL_TOOLS = 43;

describe('HTTP server', () => {
  const servers: Server[] = [];
  after(() => Promise.all(servers.map((s) => s.stop())));

  it('lists all tools', async () => {
    const server = await start({});
    servers.push(server);
    const names = await listTools(server.port);
    assert.equal(names.length, ALL_TOOLS);
    assert.ok(names.includes('search_recipes'));
    assert.ok(names.includes('delete_recipe'));
  });

  it('registers only read tools with COOKBOOK_READ_ONLY=1', async () => {
    const server = await start({ COOKBOOK_READ_ONLY: '1' });
    servers.push(server);
    const names = await listTools(server.port);
    assert.equal(names.length, READ_TOOLS);
    assert.ok(!names.includes('delete_recipe'));
  });

  it('takes a file through upload_file when COOKBOOK_PUBLIC_URL is set', async () => {
    const server = await start({
      COOKBOOK_PUBLIC_URL: 'https://example.com/cookbook/',
      COOKBOOK_STATE_DIR: tempDir(),
    });
    servers.push(server);
    assert.ok((await listTools(server.port)).includes('upload_file'));
    assert.match(await instructions(server.port), /call upload_file/);

    const call = await legacyRpc(server.port, 'tools/call', { name: 'upload_file', arguments: {} });
    const { result } = (await sseJson(call)) as { result: { content: { text: string }[] } };
    const { command } = JSON.parse(result.content[0].text) as { command: string };
    const path = /https:\/\/example\.com\/cookbook(\/uploads\/[\w-]+)/.exec(command)?.[1];
    assert.ok(path, command);
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: 'PUT',
      body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    });
    assert.equal(res.status, 201);
  });

  it('has no uploads in read-only mode', async () => {
    const env = { COOKBOOK_PUBLIC_URL: 'https://example.com', COOKBOOK_READ_ONLY: '1' };
    const server = await start(env);
    servers.push(server);
    assert.equal((await listTools(server.port)).length, READ_TOOLS);
    assert.doesNotMatch(await instructions(server.port), /upload_file/);
  });

  it('reports the package version', async () => {
    const server = await start({});
    servers.push(server);
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const { _meta } = await discover(server.port);
    assert.equal(_meta['io.modelcontextprotocol/serverInfo'].version, version);
  });

  it('names the default shopping list in the instructions', async () => {
    const server = await start({});
    servers.push(server);
    assert.match(await instructions(server.port), /"Shopping List" is the default list/);
  });

  it('uses COOKBOOK_DEFAULT_SHOPPING_LIST as the default list', async () => {
    const server = await start({ COOKBOOK_DEFAULT_SHOPPING_LIST: 'Groceries' });
    servers.push(server);
    assert.match(await instructions(server.port), /"Groceries" is the default list/);
  });

  it('serves a 2025-era initialize and tools/list statelessly', async () => {
    const server = await start({});
    servers.push(server);
    const init = await legacyRpc(server.port, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'gemini', version: '0' },
    });
    assert.equal(init.status, 200);
    const { result } = (await sseJson(init)) as { result: { protocolVersion: string } };
    assert.equal(result.protocolVersion, '2025-06-18');
    assert.equal(init.headers.get('mcp-session-id'), null);

    const list = await legacyRpc(server.port, 'tools/list', {});
    assert.equal(list.status, 200);
    const body = (await sseJson(list)) as { result: { tools: unknown[] } };
    assert.equal(body.result.tools.length, ALL_TOOLS);
  });

  it('refuses a foreign Host header', async () => {
    const server = await start({});
    servers.push(server);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: server.port, path: '/mcp', method: 'POST', headers: { host: 'evil.example' } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.once('error', reject);
      req.end('{}');
    });
    assert.ok(status >= 400);
  });
});

describe('CLI', () => {
  it('check-token without a token exits 2', async () => {
    const child = spawn(process.execPath, [BUNDLE, 'check-token'], {
      env: { ...process.env, COOKBOOK_TOKEN: '' },
      stdio: 'ignore',
    });
    const [code] = await once(child, 'exit');
    assert.equal(code, 2);
  });

  it('rejects an unknown command', async () => {
    const child = spawn(process.execPath, [BUNDLE, 'nope'], { stdio: 'ignore' });
    const [code] = await once(child, 'exit');
    assert.equal(code, 2);
  });
});

//#region helpers
interface Server {
  port: number;
  stop: () => Promise<void>;
}

async function start(extraEnv: Record<string, string>): Promise<Server> {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [BUNDLE, 'serve', String(port)], {
    // a dummy token is enough: tools/list never touches the network
    env: { ...process.env, COOKBOOK_TOKEN: 'smoke-test-token', ...extraEnv },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`server exited early with ${code}`)));
    child.stdout!.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening')) resolve();
    });
  });
  return {
    port,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await once(child, 'exit');
    },
  };
}

const tempDir = () => mkdtempSync(join(tmpdir(), 'cookbook-smoke-'));

async function listTools(port: number): Promise<string[]> {
  const res = await rpc(port, 'tools/list');
  assert.equal(res.status, 200);
  const { result } = (await res.json()) as { result: { tools: { name: string }[] } };
  return result.tools.map((t) => t.name);
}

interface Discovery {
  instructions: string;
  _meta: { 'io.modelcontextprotocol/serverInfo': { version: string } };
}

async function discover(port: number): Promise<Discovery> {
  const res = await rpc(port, 'server/discover');
  assert.equal(res.status, 200);
  return ((await res.json()) as { result: Discovery }).result;
}

const instructions = async (port: number) => (await discover(port)).instructions;

function rpc(port: number, method: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL,
      'mcp-method': method,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': PROTOCOL,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
}

/** A 2025-era request: no per-request envelope, no session. */
function legacyRpc(port: number, method: string, params: object) {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}

/** The 2025-era path answers as an event stream: `event: message\ndata: {...}`. */
async function sseJson(res: Response): Promise<unknown> {
  const data = (await res.text()).split('\n').find((line) => line.startsWith('data:'));
  assert.ok(data, 'no data line in the event stream');
  return JSON.parse(data.slice('data:'.length));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}
//#endregion
