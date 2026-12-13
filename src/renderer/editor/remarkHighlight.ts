/**
 * remark plugin: Obsidian `==highlight==` → `<mark>` (hast `mark` via `data.hName`).
 * Matches the editor's Highlight syntax closely enough for rendering: no spaces just inside the `==`, single line,
 * never inside code.
 */

interface MdNode {
  type: string;
  value?: string;
  position?: { start: { line: number }; end: { line: number } };
  children?: MdNode[];
  data?: { hName?: string };
}

// Delimiters can surround other inline nodes, e.g. a highlighted bold phrase.
// Only scan text nodes so code and link destinations remain literal.
function walk(node: MdNode): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  let open = -1;
  for (const child of node.children) {
    if (child.type !== 'text' || !child.value) {
      walk(child);
      if (child.type === 'break' || child.value?.includes('\n') ||
          child.position?.start.line !== child.position?.end.line) open = -1;
      next.push(child);
      continue;
    }
    const value = child.value;
    let last = 0;
    for (const match of value.matchAll(/(?<!=)==(?!=)|\n/g)) {
      const i = match.index;
      if (match[0] === '\n') {
        open = -1;
        continue;
      }
      const canClose = open >= 0 && (i > 0 ? !/\s/.test(value[i - 1]!) : next.length > open + 1);
      const canOpen = i + 2 < value.length ? !/\s/.test(value[i + 2]!) : true;
      if (!canClose && !canOpen) continue;
      if (last < i) next.push({ type: 'text', value: value.slice(last, i) });
      if (canClose) {
        const children = next.splice(open + 1);
        next[open] = { type: 'highlight', data: { hName: 'mark' }, children };
        open = -1;
      } else {
        open = next.length;
        next.push({ type: 'text', value: '==' });
      }
      last = i + 2;
    }
    if (!last) next.push(child);
    else if (last < value.length) next.push({ type: 'text', value: value.slice(last) });
  }
  node.children = next;
}

export default function remarkHighlight() {
  return (tree: MdNode) => walk(tree);
}
