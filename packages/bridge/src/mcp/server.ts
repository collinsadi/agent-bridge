import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { errorResult, type ToolResult } from '@agent-bridge/protocol';
import { stderrLogger, type Logger } from '../log.ts';
import { resolvePaths } from '../paths.ts';
import { VERSION } from '../version.ts';
import { BridgeConnection } from './connection.ts';
import { checkStep, INSTRUCTIONS, TOOLS, type ToolDefinition } from './tools.ts';
import { checkUploads, DEFAULT_UPLOAD_LIMIT_MB } from './uploads.ts';

export interface ServerOptions {
  connection: BridgeConnection;
  uploadLimitMb?: number;
}

/** Checks what only this computer can check, before a call goes to the browser. Returns the arguments to send, or an error. */
function prepare(
  tool: string,
  args: Record<string, unknown>,
  uploadLimitMb: number
): { args: Record<string, unknown> } | { error: ToolResult } {
  if (tool === 'upload_file') {
    const check = checkUploads(args.paths as string[], uploadLimitMb);
    if (!check.ok) return { error: errorResult(check.reason) };
    return { args: { ...args, paths: check.files } };
  }
  if (tool === 'batch') {
    const steps = args.steps as { tool: string; args: Record<string, unknown> }[];
    const prepared = [];
    for (const step of steps) {
      const problem = checkStep(step.tool, step.args);
      if (problem) return { error: errorResult(problem) };
      const inner = prepare(step.tool, step.args, uploadLimitMb);
      if ('error' in inner) return inner;
      prepared.push({ tool: step.tool, args: inner.args });
    }
    return { args: { steps: prepared } };
  }
  return { args };
}

export function createServer({ connection, uploadLimitMb = DEFAULT_UPLOAD_LIMIT_MB }: ServerOptions): McpServer {
  const server = new McpServer({ name: 'agent-bridge', version: VERSION }, { instructions: INSTRUCTIONS });

  const register = (tool: ToolDefinition) => {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { title: tool.title, readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly, openWorldHint: true }
      },
      async (input: Record<string, unknown>) => {
        const prepared = prepare(tool.name, input, uploadLimitMb);
        const result =
          'error' in prepared ? prepared.error : await connection.call(tool.name, prepared.args, tool.timeoutMs(prepared.args));
        return { content: result.content, ...(result.isError ? { isError: true } : {}) };
      }
    );
  };
  for (const tool of TOOLS) register(tool);
  return server;
}

/** `agent-bridge mcp`: an MCP server on stdio, for one agent session. */
export async function runMcp(): Promise<number> {
  const log: Logger = stderrLogger('agent-bridge');
  const paths = resolvePaths();
  const limit = Number(process.env.AGENT_BRIDGE_UPLOAD_LIMIT_MB);
  let server: McpServer | null = null;
  const connection = new BridgeConnection({
    paths,
    prefer: process.env.AGENT_BRIDGE_BROWSER || undefined,
    log,
    client: () => {
      const client = server?.server.getClientVersion();
      return { name: client?.name ?? 'mcp-client', ...(client?.version ? { version: client.version } : {}), pid: process.pid };
    }
  });
  connection.onNotice((notice) => log.info(`the person ${notice.kind} agents in the browser`));
  server = createServer({ connection, uploadLimitMb: Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_UPLOAD_LIMIT_MB });

  const closed = new Promise<void>((resolve) => {
    server.server.onclose = () => resolve();
    process.stdin.on('end', () => resolve());
  });
  await server.connect(new StdioServerTransport());
  await closed;
  connection.close();
  return 0;
}
