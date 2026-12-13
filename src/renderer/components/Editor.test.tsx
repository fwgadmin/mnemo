// @vitest-environment jsdom

import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import type { Note } from '../../shared/types';
import Editor, { type EditorHandle } from './Editor';
import MarkdownNoteBody from './MarkdownNoteBody';

const note: Note = {
  id: 'n', ref: 1, title: 'Title', body: '#    Old', created: 'c', modified: 'm',
  tenantId: 'default', tags: [], links: [], hideHeader: false, kind: 'markdown',
};

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it('previews the current buffer immediately and ignores a formatter that finishes after typing', async () => {
  const ref = createRef<EditorHandle>();
  const onUpdate = vi.fn(async () => true);
  const { container } = render(<Editor ref={ref} note={note} onUpdate={onUpdate} onNavigate={() => {}} />);
  const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
  await act(async () => {
    const pending = ref.current!.formatDocument();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# New' } });
    await pending;
  });
  expect(ref.current!.getBody()).toBe('# New');
  fireEvent.click(screen.getByRole('button', { name: 'Show rendered preview' }));
  expect(screen.getByRole('heading', { name: 'New' })).toBeInTheDocument();
});

it('does not replay a previous manual Save when a different note is opened', () => {
  const onUpdate = vi.fn(async () => true);
  const props = { note, onUpdate, onNavigate: () => {} };
  const { rerender } = render(<Editor {...props} saveSignal={0} />);
  rerender(<Editor {...props} saveSignal={1} />);
  rerender(<Editor {...props} saveSignal={1} note={{ ...note, id: 'next', body: 'Unrelated' }} />);
  expect(onUpdate).toHaveBeenCalledTimes(1);
  expect(onUpdate).toHaveBeenCalledWith('n', 'Title', '#    Old');
});

it('renders nested highlights, task state and an independently scrollable table', () => {
  const md = '==**bold**==\n\n- [x] complete\n\n| A | B |\n|---|---|\n| abc | def |';
  const { container } = render(<MarkdownNoteBody body={md} />);
  expect(container.querySelector('mark strong')).toHaveTextContent('bold');
  expect(screen.getByRole('checkbox')).toBeChecked();
  expect(screen.getByRole('table').parentElement).toHaveClass('overflow-x-auto');
});
