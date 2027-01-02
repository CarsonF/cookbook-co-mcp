import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from '@modelcontextprotocol/node';
import { createMcpHandler, type McpServer } from '@modelcontextprotocol/server';
import { createServer } from 'node:http';
import type { Uploads } from '../files/uploads.js';
import { receiveUpload } from './upload-route.js';

const HOST = '127.0.0.1';
const PATH = '/mcp';
const UPLOADS_PATH = '/uploads/';

/**
 * Serves MCP over HTTP at `http://127.0.0.1:<port>/mcp`:
 * protocol 2026-07-28, plus stateless 2025-era requests (no sessions), no token, loopback only.
 * With `uploads`, files are received at `/uploads/<token>`.
 */
export function serveHttp(create: () => McpServer, port: number, uploads?: Uploads) {
  const handle = toNodeHandler(createMcpHandler(create, { legacy: 'stateless' }));
  const checkHost = localhostHostValidation();
  const checkOrigin = localhostOriginValidation();

  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', `http://${HOST}`);
    if (uploads && pathname.startsWith(UPLOADS_PATH)) {
      // no Host or Origin check: a proxy may keep its public name, and the token is unguessable
      void receiveUpload(req, res, uploads, pathname.slice(UPLOADS_PATH.length));
      return;
    }
    if (!checkHost(req, res) || !checkOrigin(req, res)) return;
    if (pathname !== PATH) {
      res.writeHead(404).end();
      return;
    }
    void handle(req, res);
  });
  server.listen(port, HOST, () =>
    console.log(`cookbook-mcp listening on http://${HOST}:${port}${PATH}`),
  );
  return server;
}
