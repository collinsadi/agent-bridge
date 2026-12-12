declare const __AGENT_BRIDGE_VERSION__: string | undefined;

/** The bridge's version, set when it is built. Unbuilt (in tests), it reads as a development version. */
export const VERSION: string = typeof __AGENT_BRIDGE_VERSION__ === 'string' ? __AGENT_BRIDGE_VERSION__ : '0.0.0-dev';
