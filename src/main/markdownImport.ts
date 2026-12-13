import { CORE_SCHEMA, load } from 'js-yaml';

/** Read data-only frontmatter. Ambiguous separators and invalid metadata stay in the note. */
export function parseMarkdownImport(raw: string, fallbackTitle: string): { title: string; body: string } {
  const plain = { title: fallbackTitle, body: raw };
  const opening = /^\uFEFF?---[ \t]*(?:ya?ml|json)?[ \t]*\r?\n/i.exec(raw);
  if (!opening) return plain;
  const rest = raw.slice(opening[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) return plain;
  let metadata: unknown;
  try {
    metadata = load(rest.slice(0, closing.index), { schema: CORE_SCHEMA });
  } catch {
    return plain;
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return plain;
  const data = metadata as Record<string, unknown>;
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  let body = rest.slice(closing.index + closing[0].length);
  // serializeNoteMarkdown adds exactly one empty separator line to vault mirrors.
  if (typeof data.id === 'string' && typeof data.ref === 'number' && typeof data.tenantId === 'string') {
    body = body.replace(/^\r?\n/, '');
  }
  return { title: title || fallbackTitle, body };
}
