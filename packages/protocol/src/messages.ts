// The messages that pass between the three parts of the bridge:
//
//   MCP client (an agent) --stdio--> bridge `mcp` --socket, one line per message--> bridge `host`
//   bridge `host` --native messaging, length-prefixed--> extension in the browser
//
// The host is started by the browser and relays between the extension and any number of
// MCP servers, one session each. Every message is a plain JSON object with a `type`.

/** Bumped whenever a message changes shape in a way an older peer would misread. */
export const PROTOCOL_VERSION = 1;

/** The name the extension asks the browser for, and the name of the host's manifest file. */
export const NATIVE_HOST_NAME = 'agent_bridge.browser';

/** The extension's ID, fixed by the public key in its manifest, so a host manifest can allow it before it is published. */
export const EXTENSION_ID = 'idinaedajjfceejpaoilhekhgidemhlf';

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ImageBlock {
  type: 'image';
  /** Base64, without a data: prefix. */
  data: string;
  mimeType: string;
}

export type ContentBlock = TextBlock | ImageBlock;

/** What a tool returns: the same shape as an MCP tool result, so it passes through unchanged. */
export interface ToolResult {
  content: ContentBlock[];
  isError?: boolean;
}

/** Who is on the other end of a session. */
export interface ClientInfo {
  /** The MCP client's own name, from the `clientInfo` it gives when it connects. */
  name: string;
  version?: string;
  /** Process ID of the bridge's MCP server for this client. */
  pid: number;
}

export interface SessionInfo {
  id: string;
  client: ClientInfo;
  openedAt: number;
}

/** The browser behind a host, as the host and the extension see it. */
export interface BrowserInfo {
  /** The browser's application name, from the host's parent process, such as `Dia`. */
  name: string;
  userAgent: string;
  brands: string[];
  extensionVersion: string;
}

/** Something the person at the browser did that agents should know about. */
export type Notice = { kind: 'paused' } | { kind: 'resumed' };

// Extension -> host

export interface ExtensionHello {
  type: 'hello';
  protocol: number;
  extensionVersion: string;
  userAgent: string;
  brands: string[];
  paused: boolean;
}

export interface ExtensionResult {
  type: 'result';
  id: string;
  result: ToolResult;
}

export interface ExtensionNotice {
  type: 'notice';
  notice: Notice;
}

export type ExtensionMessage = ExtensionHello | ExtensionResult | ExtensionNotice;

// Host -> extension

export interface HostWelcome {
  type: 'welcome';
  protocol: number;
  hostVersion: string;
  browserName: string;
}

export interface SessionOpen {
  type: 'session.open';
  session: SessionInfo;
}

export interface SessionClose {
  type: 'session.close';
  sessionId: string;
}

export interface ToolCall {
  type: 'call';
  id: string;
  sessionId: string;
  tool: string;
  args: Record<string, unknown>;
}

export type HostToExtension = HostWelcome | SessionOpen | SessionClose | ToolCall;

// MCP server (client) -> host

export interface ClientHello {
  type: 'hello';
  protocol: number;
  client: ClientInfo;
  /** Ask for status only: no session is opened, and no tools may be called. */
  watch?: boolean;
}

export interface ClientCall {
  type: 'call';
  id: string;
  tool: string;
  args: Record<string, unknown>;
}

export type ClientMessage = ClientHello | ClientCall;

// Host -> MCP server (client)

export interface ClientWelcome {
  type: 'welcome';
  protocol: number;
  /** Null for a watcher. */
  sessionId: string | null;
  browser: BrowserInfo;
  sessions: SessionInfo[];
  paused: boolean;
}

export interface ClientResult {
  type: 'result';
  id: string;
  result: ToolResult;
}

export interface ClientNotice {
  type: 'notice';
  notice: Notice;
}

export interface ClientRefusal {
  type: 'refused';
  reason: string;
}

export type HostToClient = ClientWelcome | ClientResult | ClientNotice | ClientRefusal;

/** Written by each running host as `<home>/run/<pid>.json`, so MCP servers can find it. */
export interface HostRecord {
  protocol: number;
  pid: number;
  socket: string;
  hostVersion: string;
  browser: BrowserInfo;
  startedAt: number;
}

export function textResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }] };
}

export function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

// Checks on what arrives from the other side. They test shape, not meaning.

type Shape = Record<string, unknown>;

const isObject = (value: unknown): value is Shape => typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

function isNotice(value: unknown): value is Notice {
  return isObject(value) && (value.kind === 'paused' || value.kind === 'resumed');
}

function isContentBlock(value: unknown): value is ContentBlock {
  if (!isObject(value)) return false;
  if (value.type === 'text') return isString(value.text);
  if (value.type === 'image') return isString(value.data) && isString(value.mimeType);
  return false;
}

export function isToolResult(value: unknown): value is ToolResult {
  return (
    isObject(value) &&
    Array.isArray(value.content) &&
    value.content.every(isContentBlock) &&
    (value.isError === undefined || typeof value.isError === 'boolean')
  );
}

function isClientInfo(value: unknown): value is ClientInfo {
  return isObject(value) && isString(value.name) && isNumber(value.pid) && (value.version === undefined || isString(value.version));
}

export function parseExtensionMessage(value: unknown): ExtensionMessage | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'hello':
      return isNumber(value.protocol) &&
        isString(value.extensionVersion) &&
        isString(value.userAgent) &&
        isStringArray(value.brands) &&
        typeof value.paused === 'boolean'
        ? (value as unknown as ExtensionHello)
        : null;
    case 'result':
      return isString(value.id) && isToolResult(value.result) ? (value as unknown as ExtensionResult) : null;
    case 'notice':
      return isNotice(value.notice) ? (value as unknown as ExtensionNotice) : null;
    default:
      return null;
  }
}

export function parseHostToExtension(value: unknown): HostToExtension | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'welcome':
      return isNumber(value.protocol) && isString(value.hostVersion) && isString(value.browserName)
        ? (value as unknown as HostWelcome)
        : null;
    case 'session.open':
      return isObject(value.session) && isString(value.session.id) && isClientInfo(value.session.client) && isNumber(value.session.openedAt)
        ? (value as unknown as SessionOpen)
        : null;
    case 'session.close':
      return isString(value.sessionId) ? (value as unknown as SessionClose) : null;
    case 'call':
      return isString(value.id) && isString(value.sessionId) && isString(value.tool) && isObject(value.args)
        ? (value as unknown as ToolCall)
        : null;
    default:
      return null;
  }
}

export function parseClientMessage(value: unknown): ClientMessage | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'hello':
      return isNumber(value.protocol) && isClientInfo(value.client) && (value.watch === undefined || typeof value.watch === 'boolean')
        ? (value as unknown as ClientHello)
        : null;
    case 'call':
      return isString(value.id) && isString(value.tool) && isObject(value.args) ? (value as unknown as ClientCall) : null;
    default:
      return null;
  }
}

export function parseHostToClient(value: unknown): HostToClient | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'welcome':
      return isNumber(value.protocol) &&
        (value.sessionId === null || isString(value.sessionId)) &&
        isObject(value.browser) &&
        Array.isArray(value.sessions)
        ? (value as unknown as ClientWelcome)
        : null;
    case 'result':
      return isString(value.id) && isToolResult(value.result) ? (value as unknown as ClientResult) : null;
    case 'notice':
      return isNotice(value.notice) ? (value as unknown as ClientNotice) : null;
    case 'refused':
      return isString(value.reason) ? (value as unknown as ClientRefusal) : null;
    default:
      return null;
  }
}

export function parseHostRecord(value: unknown): HostRecord | null {
  if (!isObject(value)) return null;
  const browser = value.browser;
  return isNumber(value.protocol) &&
    isNumber(value.pid) &&
    isString(value.socket) &&
    isString(value.hostVersion) &&
    isNumber(value.startedAt) &&
    isObject(browser) &&
    isString(browser.name) &&
    isString(browser.extensionVersion)
    ? (value as unknown as HostRecord)
    : null;
}
