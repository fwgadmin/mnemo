import * as prettier from 'prettier/standalone';
import * as markdownPlugin from 'prettier/plugins/markdown';

export async function formatMarkdown(source: string, cursorOffset: number) {
  return prettier.formatWithCursor(source, {
    cursorOffset,
    parser: 'markdown',
    plugins: [markdownPlugin],
    proseWrap: 'preserve',
  });
}
