// The toolbar popup: whether the bridge program is connected, which agents are using the browser,
// and the person's controls over them. Every line is built with textContent: session labels come
// from the agent, so they are never read as markup.

import { POPUP_PORT, type PopupCommand, type PopupState, type SessionView } from '../ui.ts';

const port = chrome.runtime.connect({ name: POPUP_PORT });
const send = (command: PopupCommand): void => port.postMessage(command);

const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The popup has no #${id}.`);
  return element;
};

/** Text with `code` spans, as the bridge writes its hints. */
function withCode(text: string): Node[] {
  return text.split('`').map((part, index) => {
    if (index % 2 === 0) return document.createTextNode(part);
    const code = document.createElement('code');
    code.textContent = part;
    return code;
  });
}

function button(text: string, className: string, onClick: () => void, title?: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  if (title) element.title = title;
  element.addEventListener('click', onClick);
  return element;
}

function row(session: SessionView): HTMLLIElement {
  const item = document.createElement('li');
  item.dataset.stopped = String(session.stopped);
  const name = button(session.label, 'name', () => send({ do: 'show', sessionId: session.id }), 'Show its tab');
  const meta = document.createElement('span');
  meta.className = 'quiet';
  meta.textContent = session.stopped ? 'Stopped' : `${session.tabs} tab${session.tabs === 1 ? '' : 's'}`;
  const action = session.stopped
    ? button('Allow', 'stop', () => send({ do: 'allow', sessionId: session.id }), 'Let this agent use the browser again')
    : button('Stop', 'stop', () => send({ do: 'stop', sessionId: session.id }), 'Refuse this agent’s calls and let go of its tabs');
  item.append(name, meta, action);
  return item;
}

function render(state: PopupState): void {
  document.body.dataset.link = state.link.state;
  document.body.dataset.paused = String(state.paused);
  byId('version').textContent = state.version;

  const { link } = state;
  const connection =
    link.state === 'connected'
      ? `Connected to agent-bridge ${link.hostVersion}`
      : link.state === 'connecting'
        ? 'Connecting to agent-bridge'
        : link.state === 'not-installed'
          ? 'agent-bridge is not installed'
          : link.state === 'refused'
            ? 'agent-bridge refused this extension'
            : 'Not connected to agent-bridge';
  const detail = 'detail' in link ? withCode(link.detail) : [];
  // Paused comes first: it is what the person chose. The connection moves to the line below.
  byId('link-state').textContent = state.paused ? 'Agents are paused' : connection;
  byId('link-detail').replaceChildren(...(state.paused && !detail.length ? [document.createTextNode(`${connection}.`)] : detail));
  byId('reconnect').hidden = link.state === 'connected' || link.state === 'connecting';

  byId('sessions').replaceChildren(...state.sessions.map(row));
  byId('no-sessions').hidden = state.sessions.length > 0;

  byId('pause').textContent = state.paused ? 'Resume agents' : 'Pause agents';
  byId('pause-note').textContent = state.paused
    ? 'Their calls are refused until you resume.'
    : 'Pausing refuses every agent’s calls and lets go of their tabs at once.';
}

port.onMessage.addListener((state: PopupState) => render(state));
byId('pause').addEventListener('click', () => send({ do: document.body.dataset.paused === 'true' ? 'resume' : 'pause' }));
byId('reconnect').addEventListener('click', () => send({ do: 'reconnect' }));
