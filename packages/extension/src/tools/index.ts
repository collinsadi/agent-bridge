import { errorResult, type ToolResult } from '@agent-bridge/protocol';
import { computerTools } from './computer.ts';
import { ToolError, type Args, type ToolContext } from './context.ts';
import { pageTools } from './page.ts';
import { scriptTools } from './script.ts';
import { tabTools } from './tabs.ts';

type Handler = (ctx: ToolContext, args: Args) => Promise<ToolResult>;

const HANDLERS: Record<string, Handler> = { ...tabTools, ...computerTools, ...pageTools, ...scriptTools };

export const TOOL_NAMES = Object.keys(HANDLERS);

/** Runs one tool call. Every failure becomes an error result the agent can read. */
export async function runTool(ctx: ToolContext, tool: string, args: Args): Promise<ToolResult> {
  const handler = HANDLERS[tool];
  if (!handler) return errorResult(`This version of the extension has no "${tool}" tool. Update the extension.`);
  try {
    return await handler(ctx, args);
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.message);
    return errorResult(`${tool} failed: ${(error as Error).message ?? String(error)}`);
  }
}
