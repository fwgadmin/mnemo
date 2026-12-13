import { expect, it } from 'vitest';
import { extractMarkdownHeadings } from './markdownOutline';

it('outlines the rendered headings with their original source lines', () => {
  const md = '  # **Start** [here](url) ###\r\n\r\n~~~md\r\n# Example\r\n~~~\r\n\r\nNext\r\n----\r\n\r\n    # code';
  expect(extractMarkdownHeadings(md)).toEqual([
    { level: 1, text: 'Start here', line: 1 },
    { level: 2, text: 'Next', line: 7 },
  ]);
});
