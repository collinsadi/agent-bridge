import { describe, expect, it } from 'vitest';
import { parseChord, parseKeys } from '../src/tools/keys.ts';

describe('reading keys', () => {
  it('knows named keys and their aliases', () => {
    expect(parseChord('Enter', 'linux')).toMatchObject({ definition: { key: 'Enter', keyCode: 13 }, modifiers: 0, text: '\r' });
    expect(parseChord('esc', 'linux').definition.key).toBe('Escape');
    expect(parseChord('PageDown', 'linux').definition.keyCode).toBe(34);
    expect(parseChord('F5', 'linux').definition).toMatchObject({ key: 'F5', keyCode: 116 });
    expect(parseChord('space', 'linux')).toMatchObject({ definition: { code: 'Space' }, text: ' ' });
  });

  it('types characters, holding shift where a US keyboard needs it', () => {
    expect(parseChord('a', 'linux')).toMatchObject({ definition: { code: 'KeyA', keyCode: 65 }, modifiers: 0, text: 'a' });
    expect(parseChord('A', 'linux')).toMatchObject({ definition: { code: 'KeyA' }, modifiers: 8, text: 'A' });
    expect(parseChord('?', 'linux')).toMatchObject({ definition: { code: 'Slash', keyCode: 191 }, modifiers: 8, text: '?' });
    expect(parseChord('7', 'linux').definition.code).toBe('Digit7');
  });

  it('holds modifiers, and types nothing while cmd, ctrl or alt is down', () => {
    const chord = parseChord('ctrl+shift+t', 'linux');
    expect(chord.modifiers).toBe(2 | 8);
    expect(chord.held.map((key) => key.key)).toEqual(['Control', 'Shift']);
    expect(chord.text).toBeUndefined();
    expect(parseChord('cmd++', 'mac')).toMatchObject({ definition: { key: '+' }, modifiers: 4 | 8 });
    expect(parseChord('shift', 'linux').definition.key).toBe('Shift');
  });

  it('adds the editing commands macOS needs for its shortcuts, and only there', () => {
    expect(parseChord('cmd+a', 'mac').commands).toEqual(['selectAll']);
    expect(parseChord('cmd+shift+z', 'mac').commands).toEqual(['redo']);
    expect(parseChord('cmd+shift+ArrowLeft', 'mac').commands).toEqual(['moveToBeginningOfLineAndModifySelection']);
    expect(parseChord('alt+Backspace', 'mac').commands).toEqual(['deleteWordBackward']);
    expect(parseChord('ctrl+a', 'mac').commands).toEqual([]);
    expect(parseChord('ctrl+a', 'linux').commands).toEqual([]);
  });

  it('reads several chords separated by spaces', () => {
    expect(parseKeys('Tab Tab Enter', 'linux').map((press) => press.definition.key)).toEqual(['Tab', 'Tab', 'Enter']);
    expect(parseKeys(' ', 'linux')[0]?.definition.code).toBe('Space');
  });

  it('says what is wrong with a key it cannot read', () => {
    expect(() => parseChord('hyper+a', 'linux')).toThrow(/not a modifier/);
    expect(() => parseChord('Launch', 'linux')).toThrow(/not a key name/);
    expect(() => parseKeys('   ', 'linux')).toThrow(/at least one key/);
  });
});
