import { McpServer } from '@modelcontextprotocol/server';
import { CookbookClient } from '../api/index.js';
import { createBackups } from '../files/backups.js';
import { createUploads } from '../files/uploads.js';
import { registerTools } from '../tools/index.js';
import { loadConfig } from './config.js';
import { serverInstructions } from './instructions.js';

/**
 * A factory for MCP servers that share one API client; each transport call gets a fresh server.
 * `log` gets the background refresh failures: stdout is fine over HTTP, but not over stdio.
 * `http` allows file uploads, which need the HTTP server to receive them.
 */
export function createServerFactory(log: (message: string) => void, { http = false } = {}) {
  const config = loadConfig();
  const uploads =
    http && config.publicUrl && !config.readOnly
      ? createUploads({ dir: config.uploadDir, url: config.publicUrl, keep: config.uploadKeep })
      : undefined;
  const context = {
    config,
    client: new CookbookClient(config.token, { log, cache: config.cache }),
    backup: createBackups({ dir: config.backupDir, keep: config.backupKeep }),
    uploads,
  };
  const create = () => {
    const server = new McpServer(
      { name: 'cookbook', version: __VERSION__ },
      { instructions: serverInstructions(config, { uploads: !!uploads }) },
    );
    registerTools(server, context);
    return server;
  };
  return {
    config,
    uploads,
    create,
    warm: () => context.client.warm(),
    [Symbol.asyncDispose]: () => context.client[Symbol.asyncDispose](),
  };
}
