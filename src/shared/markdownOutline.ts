import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm);

interface OutlineNode {
  type: string;
  value?: string;
  alt?: string | null;
  children?: OutlineNode[];
}

function label(node: OutlineNode): string {
  return node.value ?? node.alt ?? node.children?.map(label).join('') ?? '';
}

/** Use the preview grammar so fenced examples never become navigation targets. */
export function extractMarkdownHeadings(body: string): { level: number; text: string; line: number }[] {
  const out: { level: number; text: string; line: number }[] = [];
  for (const node of parser.parse(body).children) {
    if (node.type !== 'heading' || !node.position) continue;
    const text = label(node).replace(/\s+/g, ' ').trim();
    if (text) out.push({ level: node.depth, text, line: node.position.start.line });
  }
  return out;
}
