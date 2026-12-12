import net from 'node:net';
import { encodeLine, LineReader, parseHostToClient, PROTOCOL_VERSION, type ClientWelcome, type HostRecord } from '@agent-bridge/protocol';

/** Asks a running host how it is, without opening a session: which browser, which sessions, paused or not. */
export function watchHost(host: HostRecord, timeoutMs = 2000): Promise<ClientWelcome> {
  return new Promise((resolve, reject) => {
    const reader = new LineReader();
    const socket = net.connect(host.socket);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('no answer'));
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () =>
      socket.write(
        encodeLine({ type: 'hello', protocol: PROTOCOL_VERSION, client: { name: 'agent-bridge', pid: process.pid }, watch: true })
      )
    );
    socket.on('data', (chunk: string) => {
      for (const raw of reader.push(chunk)) {
        const message = parseHostToClient(raw);
        if (message?.type === 'welcome') {
          clearTimeout(timer);
          socket.end();
          resolve(message);
        } else if (message?.type === 'refused') {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error(message.reason));
        }
      }
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
