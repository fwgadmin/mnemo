import { describe, expect, it } from 'vitest';
import { parseMarkdownImport } from './markdownImport';
import { serializeNoteMarkdown } from './store/noteMarkdown';

describe('Markdown import', () => {
  it('preserves code indentation, hard breaks, and trailing newlines', () => {
    const body = '    code\r\ntext  \r\n\r\n';
    expect(parseMarkdownImport(body, 'File')).toEqual({ title: 'File', body });
    expect(parseMarkdownImport('\uFEFF---\r\ntitle: Test\r\n---\r\n' + body, 'File')).toEqual({ title: 'Test', body });
  });

  it('keeps invalid headers, ordinary thematic breaks and unsupported metadata as text', () => {
    for (const raw of ['---\nHello\n---\nBody', '---\ntitle: [\n---\nBody', '---other\na: 1\n---\nBody', '---\nBody']) {
      expect(parseMarkdownImport(raw, 'File')).toEqual({ title: 'File', body: raw });
    }
  });

  it('round trips a vault mirror with its own leading blank line', () => {
    const body = '\n    x  \n';
    const raw = serializeNoteMarkdown({
      id: 'n', ref: 2, title: 'Test', body, created: 'c', modified: 'm',
      tags: [], links: [], tenantId: 'default', hideHeader: false, kind: 'markdown',
    });
    expect(parseMarkdownImport(raw, 'File')).toEqual({ title: 'Test', body });
  });
});
