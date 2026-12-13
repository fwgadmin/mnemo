import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, it } from 'vitest';
import { LocalNoteStore } from './store/NoteStore';
import { syncWorkspaceFolder } from './workspaceImport';

it('separates identical relative paths, migrates legacy mappings and skips unchanged files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mnemo-import-'));
  const store = new LocalNoteStore(path.join(root, 'notes.db'), path.join(root, 'vault'));
  try {
    const a = path.join(root, 'A');
    const b = path.join(root, 'B');
    const map = path.join(root, 'map.json');
    for (const dir of [a, b]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(a, 'README.md'), '    one\n');
    fs.writeFileSync(path.join(b, 'README.md'), 'two');
    const original = await store.create({ title: 'README', body: '    one\n', tags: ['Workspace'] });
    fs.writeFileSync(map, JSON.stringify({ version: 1, files: { 'README.md': original.id } }));
    expect(await syncWorkspaceFolder(store, b, map, 'default', a)).toEqual({ imported: 1, updated: 0 });
    expect(await syncWorkspaceFolder(store, a, map)).toEqual({ imported: 0, updated: 0 });
    expect(await store.read(original.id)).toEqual(original);
    expect(await store.list()).toHaveLength(2);
    fs.writeFileSync(path.join(b, 'README.md'), 'changed');
    expect(await syncWorkspaceFolder(store, b, map)).toEqual({ imported: 0, updated: 1 });
    expect((await store.read(original.id))?.body).toBe('    one\n');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
