// The page as its accessibility tree: what each element is and what it is called, as a person using a
// screen reader would meet it. It is rendered as an indented outline, with a reference for each
// element an agent can act on, and searched by what elements say or are.

export interface AXValue {
  type?: string;
  value?: unknown;
}

export interface AXNode {
  nodeId: string;
  ignored: boolean;
  role?: AXValue;
  name?: AXValue;
  description?: AXValue;
  value?: AXValue;
  properties?: { name: string; value: AXValue }[];
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

export const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'listbox',
  'treeitem',
  'textfield',
  'DisclosureTriangle'
]);

/** Containers with nothing to say of their own: their children stand in their place. */
const TRANSPARENT_ROLES = new Set([
  'generic',
  'none',
  'presentation',
  'GenericContainer',
  'Section',
  'Div',
  'LayoutTable',
  'LayoutTableRow',
  'LayoutTableCell'
]);
const SKIPPED_ROLES = new Set(['InlineTextBox', 'LineBreak', 'ListMarker']);
const TEXT_ROLE = 'StaticText';

const SHOWN_PROPERTIES = [
  'checked',
  'selected',
  'pressed',
  'expanded',
  'disabled',
  'required',
  'readonly',
  'invalid',
  'level',
  'focused',
  'modal'
];

const flat = (value: unknown, length = 150): string => {
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  const squeezed = text.replace(/\s+/g, ' ').trim();
  return squeezed.length > length ? `${squeezed.slice(0, length - 1)}…` : squeezed;
};

export const roleOf = (node: AXNode): string => flat(node.role?.value) || 'unknown';
export const nameOf = (node: AXNode): string => flat(node.name?.value);

function attributes(node: AXNode): string {
  const parts: string[] = [];
  for (const property of node.properties ?? []) {
    if (!SHOWN_PROPERTIES.includes(property.name)) continue;
    const value = property.value.value;
    if (value === false || value === 'false' || value === undefined) {
      if (property.name === 'checked' || property.name === 'expanded') parts.push(`[${property.name}=false]`);
      continue;
    }
    if (property.name === 'focused' && value !== true) continue;
    parts.push(value === true || value === 'true' ? `[${property.name}]` : `[${property.name}=${flat(value, 40)}]`);
  }
  return parts.join(' ');
}

function valueOf(node: AXNode, name: string): string {
  const value = flat(node.value?.value, 200);
  return value && value !== name ? value : '';
}

export interface RenderOptions {
  filter: 'all' | 'interactive';
  maxDepth: number;
  maxChars: number;
  /** The reference for a DOM node, made the first time it is asked for. */
  refFor: (backendDOMNodeId: number) => string;
  /** Render only the subtree of this DOM node. */
  root?: number;
}

export interface Rendered {
  text: string;
  lines: number;
  /** Lines left out to stay within maxChars. */
  omitted: number;
  /** Whether the page has frames, whose content the tree leaves out. */
  frames: boolean;
}

export class Tree {
  readonly #nodes: AXNode[];
  readonly #byId: Map<string, AXNode>;

  constructor(nodes: AXNode[]) {
    this.#nodes = nodes;
    this.#byId = new Map(nodes.map((node) => [node.nodeId, node]));
  }

  get root(): AXNode | undefined {
    return this.#nodes.find((node) => !node.parentId || !this.#byId.has(node.parentId)) ?? this.#nodes[0];
  }

  byBackendId(backendDOMNodeId: number): AXNode | undefined {
    return this.#nodes.find((node) => node.backendDOMNodeId === backendDOMNodeId);
  }

  children(node: AXNode): AXNode[] {
    return (node.childIds ?? []).map((id) => this.#byId.get(id)).filter((child): child is AXNode => child !== undefined);
  }

  parent(node: AXNode): AXNode | undefined {
    return node.parentId ? this.#byId.get(node.parentId) : undefined;
  }

  /** The children that show, with transparent and ignored containers replaced by their own children. */
  visibleChildren(node: AXNode): AXNode[] {
    const out: AXNode[] = [];
    for (const child of this.children(node)) {
      const role = roleOf(child);
      if (SKIPPED_ROLES.has(role)) continue;
      if (child.ignored || (TRANSPARENT_ROLES.has(role) && !nameOf(child))) out.push(...this.visibleChildren(child));
      else out.push(child);
    }
    return out;
  }

  /** Every node in document order. */
  *walk(node: AXNode | undefined = this.root): Generator<AXNode> {
    if (!node) return;
    yield node;
    for (const child of this.children(node)) yield* this.walk(child);
  }

  render(options: RenderOptions): Rendered {
    const start = options.root === undefined ? this.root : this.byBackendId(options.root);
    const lines: string[] = [];
    let frames = false;
    let size = 0;
    let omitted = 0;
    const emit = (line: string) => {
      if (size + line.length + 1 > options.maxChars) {
        omitted += 1;
        return;
      }
      size += line.length + 1;
      lines.push(line);
    };
    const describe = (node: AXNode, depth: number, text: string): string => {
      const role = roleOf(node);
      const name = nameOf(node);
      const ref = node.backendDOMNodeId !== undefined ? ` [ref=${options.refFor(node.backendDOMNodeId)}]` : '';
      const extra = attributes(node);
      const value = valueOf(node, name);
      const tail = value ? `: ${value}` : text ? `: ${text}` : '';
      return `${'  '.repeat(depth)}- ${role}${name ? ` ${JSON.stringify(name)}` : ''}${extra ? ` ${extra}` : ''}${ref}${tail}`;
    };

    if (options.filter === 'interactive') {
      for (const node of this.walk(start)) {
        if (node.ignored) continue;
        const role = roleOf(node);
        if (role === 'Iframe') frames = true;
        if (INTERACTIVE_ROLES.has(role)) emit(describe(node, 0, ''));
      }
      return { text: lines.join('\n'), lines: lines.length, omitted, frames };
    }

    const visit = (node: AXNode, depth: number, parentName: string) => {
      const role = roleOf(node);
      if (role === 'Iframe') frames = true;
      const name = nameOf(node);
      const children = this.visibleChildren(node);
      if (role === TEXT_ROLE) {
        if (name && !parentName.includes(name)) emit(`${'  '.repeat(depth)}- text: ${name}`);
        return;
      }
      if (role === 'RootWebArea') {
        for (const child of children) visit(child, depth, name);
        return;
      }
      // A container of text alone reads as one line: "- paragraph: This page is for…".
      const texts = children.every((child) => roleOf(child) === TEXT_ROLE);
      const joined = texts ? flat(children.map((child) => nameOf(child)).join(' '), 300) : '';
      const inline = texts && joined && joined !== name ? joined : '';
      emit(describe(node, depth, inline));
      if (texts || depth + 1 >= options.maxDepth) return;
      for (const child of children) visit(child, depth + 1, name);
    };
    if (start) {
      if (start.ignored || TRANSPARENT_ROLES.has(roleOf(start))) for (const child of this.visibleChildren(start)) visit(child, 0, '');
      else visit(start, 0, '');
    }
    return { text: lines.join('\n'), lines: lines.length, omitted, frames };
  }

  /**
   * The elements that best match a description such as "search box" or "Sign in button": by the words
   * of their name, value and description, and by role where a word names one.
   */
  find(query: string, limit: number): AXNode[] {
    const all = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const meaningful = all.filter((word) => !STOP_WORDS.has(word));
    const words = meaningful.length ? meaningful : all;
    const roles = new Set(words.flatMap((word) => ROLE_WORDS[word] ?? []));
    const phrase = all.join(' ');
    const scored: { node: AXNode; score: number; order: number }[] = [];
    let order = 0;
    for (const node of this.walk()) {
      order += 1;
      if (node.ignored) continue;
      const role = roleOf(node);
      if (SKIPPED_ROLES.has(role) || role === 'RootWebArea' || TRANSPARENT_ROLES.has(role)) continue;
      const name = nameOf(node).toLowerCase();
      const haystack = `${name} ${flat(node.value?.value).toLowerCase()} ${flat(node.description?.value).toLowerCase()}`;
      const found = words.filter((word) => haystack.includes(word)).length;
      const roleMatch = roles.has(role);
      if (!found && !roleMatch) continue;
      if (role === TEXT_ROLE) {
        // The text inside a button or link that the button or link already names.
        const parent = this.parent(node);
        if (parent && nameOf(parent).toLowerCase() === name) continue;
      }
      let score = words.length ? (20 * found) / words.length : 0;
      if (phrase && name === phrase) score += 100;
      else if (phrase && haystack.includes(phrase)) score += 50;
      if (roleMatch) score += 30;
      if (INTERACTIVE_ROLES.has(role)) score += 5;
      if (role === TEXT_ROLE) score -= 2;
      scored.push({ node, score, order });
    }
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    return scored.slice(0, limit).map((entry) => entry.node);
  }
}

const STOP_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'with', 'at', 'by', 'is', 'my', 'this', 'that']);

const ROLE_WORDS: Record<string, string[]> = {
  button: ['button'],
  buttons: ['button'],
  link: ['link'],
  links: ['link'],
  field: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
  input: ['textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio'],
  textbox: ['textbox', 'searchbox'],
  box: ['textbox', 'searchbox', 'combobox', 'checkbox'],
  search: ['searchbox'],
  checkbox: ['checkbox'],
  tick: ['checkbox'],
  radio: ['radio'],
  dropdown: ['combobox', 'listbox'],
  select: ['combobox', 'listbox'],
  menu: ['menu', 'menuitem', 'combobox'],
  tab: ['tab'],
  heading: ['heading'],
  title: ['heading'],
  image: ['image', 'img'],
  picture: ['image', 'img'],
  icon: ['image', 'img'],
  logo: ['image', 'img'],
  switch: ['switch'],
  toggle: ['switch', 'checkbox'],
  slider: ['slider'],
  option: ['option'],
  dialog: ['dialog', 'alertdialog']
};
