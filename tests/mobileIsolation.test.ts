import { beforeEach, expect, it, vi } from 'vitest';
import { bindDatabase, databaseKey, storageKey } from '../apps/mnemo-mobile/src/data/database';
import {
  loadNotesWithFallback, loadNoteWithFallback, persistNoteCreate, persistNoteUpdate, persistNoteDelete, runFlushOutbox,
} from '../apps/mnemo-mobile/src/sync/persist';
import { legacyDrafts } from '../apps/mnemo-mobile/src/sync/legacyDrafts';
import { enqueueDelete, enqueueUpdate } from '../apps/mnemo-mobile/src/sync/outbox';
import { loadNoteListCache } from '../apps/mnemo-mobile/src/sync/noteCache';
import { loadCategoryColorsFromStorage, saveCategoryColorsToStorage } from '../apps/mnemo-mobile/src/storage/categoryColorsStorage';

const db = vi.hoisted(() => ({
  getNote: vi.fn(), createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(), listNotes: vi.fn(),
}));
const store = new Map<string, string>();
vi.mock('../apps/mnemo-mobile/src/storage/asyncStorageSafe', () => ({
  kvGetItem: async (key: string) => store.get(key) ?? null,
  kvSetItem: async (key: string, value: string) => store.set(key, value),
  kvRemoveItem: async (key: string) => store.delete(key),
}));
vi.mock('../apps/mnemo-mobile/src/data/deviceNotes', () => ({}));
vi.mock('../apps/mnemo-mobile/src/data/turso', () => db);
vi.mock('../apps/mnemo-mobile/src/lib/randomUUID', () => ({ randomUUID: () => 'same' }));
vi.mock('../apps/mnemo-mobile/src/data/noteLinks', () => ({ refreshOutgoingLinksForNote: vi.fn() }));

const client = (url: string) => bindDatabase({} as Parameters<typeof bindDatabase>[0], url);
const a = client('libsql://a.example');
const b = client('libsql://b.example');
const t = 'default';

beforeEach(() => {
  store.clear();
  vi.resetAllMocks();
  db.updateNote.mockResolvedValue({ id: 'same' });
});

it('does not share bodies, lists, search or pending mutations across servers with identical IDs', async () => {
  const { note } = await persistNoteCreate(a, t, false, { initialTitle: 'A' });
  await persistNoteUpdate(a, t, false, note, { body: 'private A' });
  expect(await loadNoteWithFallback(b, t, false, 'same')).toBeNull();
  expect(await loadNoteWithFallback(a, 'other', false, 'same')).toBeNull();
  expect(await loadNotesWithFallback(b, t, false)).toEqual({ notes: [], fromCache: true });
  expect(await loadNoteListCache(b, t)).toBeNull();
  const { note: other } = await persistNoteCreate(b, t, false, { initialTitle: 'B' });
  await persistNoteUpdate(b, t, false, other, { body: 'private B' });
  await persistNoteDelete(b, t, false, 'same');
  expect(await runFlushOutbox(b, t)).toEqual({ ok: 1, failed: 0 });
  expect(db.deleteNote).toHaveBeenCalledWith(b, 'same', t, expect.any(String));
  expect(db.createNote).not.toHaveBeenCalled();
  expect(db.updateNote).not.toHaveBeenCalled();
  const reconnect = client('https://A.example:443/');
  expect(await loadNoteWithFallback(reconnect, t, false, 'same')).toMatchObject({ body: 'private A' });
  expect(await loadNoteListCache(reconnect, t)).toMatchObject([{ title: 'A', snippet: 'private A' }]);
  expect(await runFlushOutbox(reconnect, t)).toEqual({ ok: 2, failed: 0 });
  expect(db.updateNote).toHaveBeenCalledWith(reconnect, expect.objectContaining({ body: 'private A' }), t);
  expect(await runFlushOutbox(a, t)).toEqual({ ok: 0, failed: 0 });
});

it('isolates delayed writes and category preferences across connections', async () => {
  await enqueueUpdate(a, t, { id: 'same', body: 'first' });
  db.updateNote.mockImplementationOnce(async () => {
    await Promise.all([enqueueDelete(b, t, 'same'), enqueueUpdate(a, t, { id: 'same', body: 'replacement' })]);
    return { id: 'same' };
  });
  await runFlushOutbox(a, t);
  await runFlushOutbox(b, t);
  expect(db.deleteNote).toHaveBeenCalledOnce();
  await runFlushOutbox(a, t);
  expect(db.updateNote).toHaveBeenLastCalledWith(a, { id: 'same', body: 'replacement' }, t);
  await saveCategoryColorsToStorage(a.databaseId, { Secret: '#abcdef' });
  expect(await loadCategoryColorsFromStorage(b.databaseId)).toEqual({});
});

it('preserves old drafts locally and never guesses where to upload v1 changes', async () => {
  const original = JSON.stringify([
    { v: 1, kind: 'create', tenantId: t, input: { id: 'x', title: 'Original', body: '', hideHeader: true }, at: 'yesterday' },
    { v: 1, kind: 'update', tenantId: t, input: { id: 'x', body: 'unsent' }, at: 'today' },
    { v: 1, kind: 'delete', tenantId: t, id: 'y', at: 'today' },
  ]);
  store.set('mnemo_v1_outbox', original);
  store.set('mnemo_v1_list_default', '[{"title":"old"}]');
  store.set('mnemo_v1_note_x', JSON.stringify({ tenantId: t, id: 'x', body: 'old' }));
  for (const c of [a, b]) {
    expect(await runFlushOutbox(c, t)).toEqual({ ok: 0, failed: 0 });
    expect(await loadNoteWithFallback(c, t, false, 'x')).toBeNull();
    expect(await loadNoteListCache(c, t)).toBeNull();
  }
  expect(await legacyDrafts()).toMatchObject({ copies: [{ title: 'Original', body: 'unsent', hideHeader: true }], deletes: 1 });
  expect(store.get('mnemo_v1_outbox')).toBe(original);
  expect(db.deleteNote).not.toHaveBeenCalled();
});

it('never keys on credentials, rejects invalid endpoints and separates ports, paths and transport', () => {
  const c = client('libsql://user:pass@a.example/path?authToken=secret');
  expect(c.databaseId).toBe('a.example/path');
  expect(storageKey(c, 'note', 'a:b', 'c')).not.toEqual(storageKey(c, 'note', 'a', 'b:c'));
  expect(databaseKey('libsql://a.example:1234')).not.toBe(a.databaseId);
  expect(databaseKey('http://a.example')).not.toBe(a.databaseId);
  expect(databaseKey('libsql://a.example:443?tls=0')).not.toBe(a.databaseId);
  expect(() => client('bad')).toThrow();
});
