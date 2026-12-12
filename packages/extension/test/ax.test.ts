import { describe, expect, it } from 'vitest';
import { Tree, type AXNode } from '../src/tools/ax.ts';

const text = (nodeId: string, parentId: string, name: string): AXNode => ({
  nodeId,
  parentId,
  ignored: false,
  role: { value: 'StaticText' },
  name: { value: name }
});

/** A small page, shaped as Chrome reports it. */
const NODES: AXNode[] = [
  { nodeId: '1', ignored: false, role: { value: 'RootWebArea' }, name: { value: 'Test form' }, childIds: ['2'], backendDOMNodeId: 1 },
  {
    nodeId: '2',
    parentId: '1',
    ignored: false,
    role: { value: 'generic' },
    childIds: ['3', '4', '6', '9', '12', '14'],
    backendDOMNodeId: 2
  },
  {
    nodeId: '3',
    parentId: '2',
    ignored: false,
    role: { value: 'heading' },
    name: { value: 'Sign in to the test site' },
    properties: [{ name: 'level', value: { type: 'integer', value: 1 } }],
    childIds: ['31'],
    backendDOMNodeId: 10
  },
  text('31', '3', 'Sign in to the test site'),
  { nodeId: '4', parentId: '2', ignored: false, role: { value: 'paragraph' }, childIds: ['41'], backendDOMNodeId: 11 },
  text('41', '4', 'This page is for the tests.'),
  {
    nodeId: '6',
    parentId: '2',
    ignored: false,
    role: { value: 'textbox' },
    name: { value: 'Name' },
    value: { value: 'Ada' },
    backendDOMNodeId: 12
  },
  {
    nodeId: '9',
    parentId: '2',
    ignored: false,
    role: { value: 'checkbox' },
    name: { value: 'Subscribe to news' },
    properties: [{ name: 'checked', value: { type: 'tristate', value: 'false' } }],
    backendDOMNodeId: 13
  },
  {
    nodeId: '12',
    parentId: '2',
    ignored: false,
    role: { value: 'button' },
    name: { value: 'Sign in' },
    childIds: ['121'],
    backendDOMNodeId: 14
  },
  text('121', '12', 'Sign in'),
  { nodeId: '14', parentId: '2', ignored: true, role: { value: 'none' }, childIds: ['141'], backendDOMNodeId: 15 },
  { nodeId: '141', parentId: '14', ignored: false, role: { value: 'link' }, name: { value: 'Go to the next page' }, backendDOMNodeId: 16 }
];

function refs() {
  const given = new Map<number, string>();
  return (node: number) => {
    if (!given.has(node)) given.set(node, `e${given.size + 1}`);
    return given.get(node) as string;
  };
}

describe('the accessibility tree', () => {
  it('reads as an outline, with a reference for each element', () => {
    const { text: outline, omitted } = new Tree(NODES).render({ filter: 'all', maxDepth: 100, maxChars: 10_000, refFor: refs() });
    expect(outline.split('\n')).toEqual([
      '- heading "Sign in to the test site" [level=1] [ref=e1]',
      '- paragraph [ref=e2]: This page is for the tests.',
      '- textbox "Name" [ref=e3]: Ada',
      '- checkbox "Subscribe to news" [checked=false] [ref=e4]',
      '- button "Sign in" [ref=e5]',
      '- link "Go to the next page" [ref=e6]'
    ]);
    expect(omitted).toBe(0);
  });

  it('lists only what can be used, when asked', () => {
    const { text: outline } = new Tree(NODES).render({ filter: 'interactive', maxDepth: 100, maxChars: 10_000, refFor: refs() });
    expect(outline.split('\n').map((line) => line.split(' [')[0])).toEqual([
      '- textbox "Name"',
      '- checkbox "Subscribe to news"',
      '- button "Sign in"',
      '- link "Go to the next page"'
    ]);
  });

  it('reads one part of the page, and stops at the size it is given', () => {
    const tree = new Tree(NODES);
    expect(tree.render({ filter: 'all', maxDepth: 100, maxChars: 10_000, refFor: refs(), root: 15 }).text).toBe(
      '- link "Go to the next page" [ref=e1]'
    );
    const cut = tree.render({ filter: 'all', maxDepth: 100, maxChars: 120, refFor: refs() });
    expect(cut.lines).toBe(2);
    expect(cut.omitted).toBe(4);
  });

  it('finds elements by what they say and what they are', () => {
    const tree = new Tree(NODES);
    const first = (query: string) => tree.find(query, 5)[0]?.backendDOMNodeId;
    expect(first('Sign in button')).toBe(14);
    expect(first('name field')).toBe(12);
    expect(first('subscribe')).toBe(13);
    expect(first('next page link')).toBe(16);
    expect(tree.find('the tests', 5).map((node) => node.nodeId)).toEqual(['41']);
    expect(tree.find('checkout', 5)).toEqual([]);
  });

  it('does not offer the text inside a button as a match of its own', () => {
    expect(new Tree(NODES).find('sign in', 10).map((node) => node.nodeId)).toEqual(['12', '3']);
  });
});
