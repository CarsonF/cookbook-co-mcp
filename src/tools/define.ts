import type {
  CallToolResult,
  InputRequiredResult,
  McpServer,
  ServerContext,
  ToolAnnotations,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { CookbookClient } from '../api/index.js';
import type { createBackups } from '../files/backups.js';
import type { Uploads } from '../files/uploads.js';
import type { Config } from '../server/config.js';

export interface ToolContext {
  client: CookbookClient;
  config: Config;
  backup: ReturnType<typeof createBackups>;
  /** Set when clients can send files over HTTP. */
  uploads?: Uploads;
}

export interface Tool {
  name: string;
  annotations: ToolAnnotations;
  enabled(context: ToolContext): boolean;
  register(server: McpServer, context: ToolContext): void;
}

type Hint = 'readOnly' | 'idempotent' | 'destructive' | 'openWorld';

/**
 * One MCP tool; its file exports the result of this call.
 * `hints` say what the tool does, e.g. `['destructive', 'idempotent']` for a delete;
 * none means an additive write.
 * `enabled` leaves the tool out when the server is not set up for it.
 * `run` may return an input request (see `settleTags`) instead of a result.
 */
export function defineTool<Shape extends z.ZodRawShape>(tool: {
  name: string;
  description: string;
  inputSchema: Shape;
  hints: Hint[];
  enabled?(context: ToolContext): boolean;
  run(
    args: z.infer<z.ZodObject<Shape>>,
    context: ToolContext,
    mcp: ServerContext,
  ): CallToolResult | InputRequiredResult | Promise<CallToolResult | InputRequiredResult>;
}): Tool {
  const { name, description, inputSchema, hints, enabled = () => true, run } = tool;
  const annotations = annotate(hints);
  return {
    name,
    annotations,
    enabled,
    register: (server, context) => {
      server.registerTool(
        name,
        { description, inputSchema: z.object(inputSchema), annotations },
        (args, mcp) => run(args, context, mcp),
      );
    },
  };
}

function annotate(hints: Hint[]): ToolAnnotations {
  const has = (hint: Hint) => hints.includes(hint);
  return {
    readOnlyHint: has('readOnly'),
    destructiveHint: has('destructive'),
    idempotentHint: has('idempotent'),
    openWorldHint: has('openWorld'),
  };
}
