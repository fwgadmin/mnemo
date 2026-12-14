import { expect, it, vi } from 'vitest';
import * as device from '../apps/mnemo-mobile/src/data/deviceNotes';
import {
  loadNotesWithFallback, loadNoteWithFallback, persistNoteCreate, persistNoteDelete, persistNoteUpdate,
} from '../apps/mnemo-mobile/src/sync/persist';

vi.mock('../apps/mnemo-mobile/node_modules/expo-sqlite', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  return {
    openDatabaseAsync: async () => ({
      execAsync: (sql: string) => db.exec(sql),
      runAsync: (sql: string, ...args: string[]) => {
        const result = db.prepare(sql).run(...args);
        return { changes: result.changes, lastInsertRowId: result.lastInsertRowid };
      },
      getFirstAsync: (sql: string, id: string) => db.prepare(sql).get(id),
      getAllAsync: (sql: string) => db.prepare(sql).all(),
    }),
  };
});
vi.mock('../apps/mnemo-mobile/src/storage/asyncStorageSafe', () => ({}));
vi.mock('../apps/mnemo-mobile/src/data/turso', () => ({}));

it('keeps local edits to recovered drafts if recovery runs twice', async () => {
  const note = {
    id: 'legacy-draft', ref: 0, title: 'Draft', body: 'old', tenantId: 'default',
    created: '2026-12-01', modified: '2026-12-02', tags: ['Work'], links: [], hideHeader: true,
  };
  await device.recover(note);
  await device.update({ ...note, body: 'edited on phone' });
  await device.recover(note);
  expect(await device.read(note.id)).toMatchObject({ body: 'edited on phone', hideHeader: true });
  await device.remove(note.id);
});

it('persists device notes and links without ever writing to the sync cache or outbox', async () => {
  const { note: one } = await persistNoteCreate(null, 'default', false, { initialTitle: 'Alpha' });
  const { note: two } = await persistNoteCreate(null, 'default', true);
  expect(two.ref).toBeGreaterThan(one.ref);
  const body = 'x'.repeat(200) + ' [[Alpha|read]] café';
  await persistNoteUpdate(null, 'default', false, two, { body, tags: ['Trip'] });
  expect(await loadNoteWithFallback(null, 'default', true, two.id)).toMatchObject({ body, tags: ['Trip'] });
  expect((await loadNotesWithFallback(null, 'default', false)).notes).toHaveLength(2);
  expect(await device.resolve('Alpha')).toBe(one.id);
  expect(await device.backlinks(one)).toMatchObject([{ id: two.id }]);
  expect(await device.search('Café')).toMatchObject([{ id: two.id }]);
  await persistNoteDelete(null, 'default', true, two.id);
  expect(await device.read(two.id)).toBeNull();
  await expect(device.update(two)).rejects.toThrow('no longer exists');
});
