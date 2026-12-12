// Turns what an agent writes, such as "Enter", "cmd+a" or "Tab Tab Enter", into key presses the
// DevTools protocol can send. Characters follow a US keyboard layout.

export interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  location?: number;
}

export interface KeyPress {
  definition: KeyDefinition;
  /** The protocol's modifier bits: alt 1, ctrl 2, meta 4, shift 8. */
  modifiers: number;
  /** The modifier keys held, in the order they go down. */
  held: KeyDefinition[];
  /** Text the press types, if it types any. */
  text?: string;
  /** Editing commands for macOS, where the system, not the page, turns cmd+a into select all. */
  commands: string[];
}

type Modifier = 'alt' | 'ctrl' | 'meta' | 'shift';

const BITS: Record<Modifier, number> = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

const MODIFIER_NAMES: Record<string, Modifier> = {
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  ctrl: 'ctrl',
  control: 'ctrl',
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  super: 'meta',
  win: 'meta',
  shift: 'shift'
};

const MODIFIER_KEYS: Record<Modifier, KeyDefinition> = {
  alt: { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1 },
  ctrl: { key: 'Control', code: 'ControlLeft', keyCode: 17, location: 1 },
  meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91, location: 1 },
  shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1 }
};

const NAMED: Record<string, KeyDefinition> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  capslock: { key: 'CapsLock', code: 'CapsLock', keyCode: 20 },
  contextmenu: { key: 'ContextMenu', code: 'ContextMenu', keyCode: 93 }
};
for (let n = 1; n <= 12; n += 1) NAMED[`f${n}`] = { key: `F${n}`, code: `F${n}`, keyCode: 111 + n };

const ALIASES: Record<string, string> = {
  return: 'enter',
  esc: 'escape',
  del: 'delete',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  pgup: 'pageup',
  pgdn: 'pagedown',
  spacebar: 'space',
  menu: 'contextmenu'
};

const PUNCTUATION: Record<string, [code: string, keyCode: number]> = {
  '-': ['Minus', 189],
  '=': ['Equal', 187],
  '[': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  ';': ['Semicolon', 186],
  "'": ['Quote', 222],
  ',': ['Comma', 188],
  '.': ['Period', 190],
  '/': ['Slash', 191],
  '`': ['Backquote', 192]
};

/** Characters typed with shift, and the key they are on. */
const SHIFTED: Record<string, string> = {
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: '-',
  '+': '=',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '?': '/',
  '~': '`'
};

export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyError';
  }
}

/** One character's key, and whether shift is needed to type it. */
function character(ch: string): { definition: KeyDefinition; shift: boolean } {
  if (/^[a-z]$/.test(ch))
    return { definition: { key: ch, code: `Key${ch.toUpperCase()}`, keyCode: ch.toUpperCase().charCodeAt(0), text: ch }, shift: false };
  if (/^[A-Z]$/.test(ch)) return { definition: { key: ch, code: `Key${ch}`, keyCode: ch.charCodeAt(0), text: ch }, shift: true };
  if (/^[0-9]$/.test(ch)) return { definition: { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch }, shift: false };
  const punctuation = PUNCTUATION[ch];
  if (punctuation) return { definition: { key: ch, code: punctuation[0], keyCode: punctuation[1], text: ch }, shift: false };
  const base = SHIFTED[ch];
  if (base !== undefined) {
    const under = character(base).definition;
    return { definition: { key: ch, code: under.code, keyCode: under.keyCode, text: ch }, shift: true };
  }
  return { definition: { key: ch, code: '', keyCode: 0, text: ch }, shift: false };
}

function macCommands(key: string, modifiers: number): string[] {
  const alt = (modifiers & BITS.alt) !== 0;
  const ctrl = (modifiers & BITS.ctrl) !== 0;
  const meta = (modifiers & BITS.meta) !== 0;
  const shift = (modifiers & BITS.shift) !== 0;
  if (ctrl) return [];
  const select = shift ? 'AndModifySelection' : '';
  const name = key.length === 1 ? key.toLowerCase() : key;
  if (meta && !alt) {
    const commands: Record<string, string> = {
      a: 'selectAll',
      c: 'copy',
      x: 'cut',
      v: shift ? 'pasteAndMatchStyle' : 'paste',
      z: shift ? 'redo' : 'undo',
      ArrowLeft: `moveToBeginningOfLine${select}`,
      ArrowRight: `moveToEndOfLine${select}`,
      ArrowUp: `moveToBeginningOfDocument${select}`,
      ArrowDown: `moveToEndOfDocument${select}`,
      Backspace: 'deleteToBeginningOfLine'
    };
    const command = commands[name];
    return command ? [command] : [];
  }
  if (alt && !meta) {
    const commands: Record<string, string> = {
      ArrowLeft: `moveWordLeft${select}`,
      ArrowRight: `moveWordRight${select}`,
      Backspace: 'deleteWordBackward',
      Delete: 'deleteWordForward'
    };
    const command = commands[name];
    return command ? [command] : [];
  }
  return [];
}

/** Parses one chord, such as "Enter", "a", "ctrl+shift+t" or "cmd++". */
export function parseChord(chord: string, os: string): KeyPress {
  const match = /^((?:[A-Za-z]+\+)*)(.+)$/.exec(chord);
  if (!match) throw new KeyError(`"${chord}" is not a key.`);
  const held: Modifier[] = [];
  for (const part of (match[1] ?? '').split('+').filter(Boolean)) {
    const modifier = MODIFIER_NAMES[part.toLowerCase()];
    if (!modifier) throw new KeyError(`"${part}" in "${chord}" is not a modifier. Use cmd, ctrl, alt or shift.`);
    if (!held.includes(modifier)) held.push(modifier);
  }
  const name = match[2] ?? '';
  let definition: KeyDefinition;
  const lower = name.toLowerCase();
  const alone = MODIFIER_NAMES[lower];
  if (alone && name.length > 1) {
    definition = MODIFIER_KEYS[alone];
  } else if (name.length === 1) {
    const found = character(name);
    definition = found.definition;
    if (found.shift && !held.includes('shift')) held.push('shift');
  } else {
    const named = NAMED[ALIASES[lower] ?? lower];
    if (!named)
      throw new KeyError(
        `"${name}" is not a key name. Use names such as Enter, Tab, Escape, Backspace, ArrowDown, PageDown, F5, or a single character.`
      );
    definition = named;
  }
  const modifiers = held.reduce((bits, modifier) => bits | BITS[modifier], 0);
  const typing = (modifiers & (BITS.ctrl | BITS.meta | BITS.alt)) === 0;
  return {
    definition,
    modifiers,
    held: held.map((modifier) => MODIFIER_KEYS[modifier]),
    ...(typing && definition.text !== undefined ? { text: definition.text } : {}),
    commands: os === 'mac' ? macCommands(definition.key, modifiers) : []
  };
}

/** Parses chords separated by spaces, such as "Tab Tab Enter". */
export function parseKeys(keys: string, os: string): KeyPress[] {
  if (keys === ' ') return [parseChord('space', os)];
  const chords = keys.trim().split(/\s+/).filter(Boolean);
  if (!chords.length) throw new KeyError('Name at least one key.');
  return chords.map((chord) => parseChord(chord, os));
}
