// get_page_text, javascript, read_console and read_network: the page's text, code run in the page,
// and what the page has logged and loaded.

import { errorResult, textResult, type ToolResult } from '@agent-bridge/protocol';
import { aDialog } from '../pages.ts';
import { sleep } from '../wait.ts';
import { requireString, ToolError, type Args, type ToolContext } from './context.ts';
import { describeException, evaluateIsolated, type EvaluateResult } from './evaluate.ts';
import { withTab, type Use } from './view.ts';

const MAX_RESULT = 50_000;

const numberOr = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… ${text.length - max} more characters left out.` : text;
}

function pattern(value: unknown, name: string): RegExp | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return new RegExp(value, 'i');
  } catch {
    throw new ToolError(`${name} is not a regular expression: ${value}`);
  }
}

const PAGE_TEXT = `(() => {
  const clean = (text) => text.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const main = document.querySelector('main, [role="main"], article');
  const body = document.body ? clean(document.body.innerText) : '';
  const own = main ? clean(main.innerText) : '';
  const useMain = own.length >= 200 && own.length >= body.length * 0.3;
  return { title: document.title, url: location.href, text: useMain ? own : body, main: useMain && own.length < body.length };
})()`;

/** Turns a result object into text in the page: DOM nodes as markup, cycles and functions named. */
const SERIALIZE = `function () {
  const node = (value) => value.nodeType === 1 ? value.outerHTML.slice(0, 2000) : value.nodeType === 3 ? JSON.stringify(value.textContent) : value.nodeName;
  if (typeof Node !== 'undefined' && this instanceof Node) return node(this);
  if (typeof this === 'function') return String(this).slice(0, 2000);
  const seen = new WeakSet();
  const replace = (key, value) => {
    if (typeof value === 'bigint') return value.toString() + 'n';
    if (typeof value === 'function') return '[function ' + (value.name || 'anonymous') + ']';
    if (typeof value === 'symbol') return value.toString();
    if (typeof window !== 'undefined' && value === window) return '[Window]';
    if (typeof Node !== 'undefined' && value instanceof Node) return node(value);
    if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
    if (value instanceof Map) return { Map: [...value.entries()] };
    if (value instanceof Set) return { Set: [...value.values()] };
    if (value && typeof value === 'object') {
      if (seen.has(value)) return '[circular]';
      seen.add(value);
    }
    return value;
  };
  try {
    const json = JSON.stringify(this, replace, 2);
    return json === undefined ? String(this) : json;
  } catch (error) {
    return String(this);
  }
}`;

async function run(use: Use, code: string): Promise<ToolResult> {
  const { cdp } = use.ctx;
  const tabId = use.tab.id;
  let stop: () => void = () => undefined;
  const dialog = new Promise<'dialog'>((resolve) => {
    stop = use.state.onDialog(() => resolve('dialog'));
  });
  const evaluation = cdp.send<EvaluateResult & { result: { objectId?: string; unserializableValue?: string } }>(
    tabId,
    'Runtime.evaluate',
    { expression: code, awaitPromise: true, replMode: true, userGesture: true, objectGroup: 'agent-bridge', timeout: 30_000 },
    40_000
  );
  try {
    const outcome = await Promise.race([evaluation, dialog]);
    if (outcome === 'dialog') {
      const opened = use.state.dialog;
      return textResult(
        `The code opened ${aDialog(opened)}${opened?.message ? ` saying ${JSON.stringify(opened.message)}` : ''}, and waits for it. Answer it with handle_dialog.`
      );
    }
    const { result, exceptionDetails } = outcome;
    if (exceptionDetails) return errorResult(`The code threw: ${describeException(exceptionDetails)}`);
    if (result.type === 'undefined') return textResult('undefined');
    if (result.unserializableValue) return textResult(result.unserializableValue);
    if (result.type === 'string') return textResult(cut(String(result.value), MAX_RESULT));
    if (result.value !== undefined || result.subtype === 'null') return textResult(JSON.stringify(result.value ?? null));
    if (!result.objectId) return textResult(result.description ?? result.type);
    const { result: text } = await cdp.send<EvaluateResult>(tabId, 'Runtime.callFunctionOn', {
      objectId: result.objectId,
      functionDeclaration: SERIALIZE,
      returnByValue: true
    });
    return textResult(cut(String(text.value ?? result.description ?? result.type), MAX_RESULT));
  } finally {
    stop();
    void cdp.send(tabId, 'Runtime.releaseObjectGroup', { objectGroup: 'agent-bridge' }).catch(() => undefined);
  }
}

export const scriptTools = {
  get_page_text(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      const page = await evaluateIsolated<{ title: string; url: string; text: string; main: boolean }>(
        ctx.cdp,
        use.tab.id,
        use.state,
        PAGE_TEXT
      );
      const lines = [`Title: ${page.title}`, `Address: ${page.url}`];
      if (page.main) lines.push('(This is the main content the page marks; the page has more around it. read_page shows all of it.)');
      lines.push('', cut(page.text || '(The page has no text.)', numberOr(args.max_chars, 50_000)));
      return textResult(lines.join('\n'));
    });
  },

  javascript(ctx: ToolContext, args: Args): Promise<ToolResult> {
    const code = requireString(args, 'code');
    return withTab(ctx, args, (use) => run(use, code));
  },

  read_console(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      const level = typeof args.level === 'string' ? args.level : 'all';
      const match = pattern(args.pattern, 'pattern');
      let started = '';
      if (!use.state.console) {
        // The browser keeps what the page logged before, and hands it over when collection starts.
        use.state.console = [];
        await ctx.cdp.send(use.tab.id, 'Runtime.enable');
        await ctx.cdp.send(use.tab.id, 'Log.enable');
        await sleep(200);
        started = `Collecting the console of tab ${use.tab.id} from now on; what follows is what the browser had kept from before.\n`;
      }
      const all = use.state.console ?? [];
      const wanted = all.filter((entry) => (level === 'all' || entry.level === level) && (!match || match.test(entry.text)));
      const shown = wanted.slice(-Math.max(1, numberOr(args.limit, 100)));
      if (args.clear === true) all.splice(0, all.length);
      if (!shown.length)
        return textResult(`${started}No console messages${level === 'all' ? '' : ` at level ${level}`}${match ? ' that match' : ''}.`);
      const header = `${started}${shown.length === wanted.length ? wanted.length : `The last ${shown.length} of ${wanted.length}`} console message${wanted.length === 1 ? '' : 's'}, oldest first:`;
      return textResult(
        cut(
          [header, ...shown.map((entry) => `[${entry.level}] ${entry.text}${entry.where ? `  (${entry.where})` : ''}`)].join('\n'),
          MAX_RESULT
        )
      );
    });
  },

  read_network(ctx: ToolContext, args: Args): Promise<ToolResult> {
    return withTab(ctx, args, async (use) => {
      // Requests are collected from the moment the extension attached to the tab.
      await ctx.cdp.attach(use.tab.id);
      const match = pattern(args.url_pattern, 'url_pattern');
      const entries = [...use.state.network.values()].filter(
        (entry) =>
          (!match || match.test(entry.url)) && (args.failed_only !== true || entry.failure !== undefined || (entry.status ?? 0) >= 400)
      );
      const shown = entries.slice(-Math.max(1, numberOr(args.limit, 100)));
      if (args.clear === true) use.state.network.clear();
      if (!shown.length)
        return textResult(
          `No network requests${match || args.failed_only === true ? ' that match' : ''} since the extension began watching tab ${use.tab.id}.`
        );
      const lines = shown.map((entry) => {
        const outcome = entry.failure
          ? `failed (${entry.failure})`
          : entry.status === undefined
            ? 'pending'
            : `${entry.status}${entry.statusText ? ` ${entry.statusText}` : ''}`;
        return `${entry.method} ${outcome} ${entry.type.toLowerCase()} ${entry.url}${entry.mimeType ? ` (${entry.mimeType})` : ''}`;
      });
      const header = `${shown.length === entries.length ? entries.length : `The last ${shown.length} of ${entries.length}`} request${entries.length === 1 ? '' : 's'}, oldest first:`;
      return textResult(cut([header, ...lines].join('\n'), MAX_RESULT));
    });
  }
};
