import { createClient } from '@libsql/client';
import { expect, it, vi } from 'vitest';
import { bindDatabase } from '../apps/mnemo-mobile/src/data/database';
import { createNote, getNote } from '../apps/mnemo-mobile/src/data/turso';
import {
  loadNotesWithFallback, loadNoteWithFallback, persistNoteUpdate, runFlushOutbox,
} from '../apps/mnemo-mobile/src/sync/persist';

vi.mock('../apps/mnemo-mobile/src/data/deviceNotes', () => ({}));

async function database(host: string) {
  // Run the mobile SQL against independent in-memory libSQL stores, without network credentials.
  const db = bindDatabase(createClient({ url: 'file::memory:' }), 'libsql://' + host);
  await db.executeMultiple(`
    CREATE TABLE notes (
      id TEXT PRIMARY KEY, title TEXT, body TEXT, tags TEXT, tenant_id TEXT, created_at TEXT,
      updated_at TEXT, ref INTEGER, hide_header INTEGER, kind TEXT DEFAULT 'markdown'
    );
    CREATE TABLE note_tombstones (id TEXT PRIMARY KEY, deleted_at TEXT);
    CREATE TABLE note_links (source_id TEXT, target_id TEXT);
  `);
  await createNote(db, { id: 'shared', tenantId: 'default', title: host, body: host });
  return db;
}

it('syncs an offline edit only after returning to the original libSQL database', async () => {
  const a = await database('first.example');
  const b = await database('second.example');
  try {
    const original = await loadNoteWithFallback(a, 'default', true, 'shared');
    await persistNoteUpdate(a, 'default', false, original!, { body: 'offline draft' });
    expect(await loadNoteWithFallback(b, 'default', false, 'shared')).toBeNull();
    expect(await runFlushOutbox(b, 'default')).toEqual({ ok: 0, failed: 0 });
    expect((await loadNotesWithFallback(b, 'default', true)).notes[0].snippet).toBe('second.example');
    expect((await loadNoteWithFallback(a, 'default', false, 'shared'))?.body).toBe('offline draft');
    expect(await runFlushOutbox(a, 'default')).toEqual({ ok: 1, failed: 0 });
    expect((await getNote(a, 'shared'))?.body).toBe('offline draft');
    expect((await getNote(b, 'shared'))?.body).toBe('second.example');
  } finally {
    a.close();
    b.close();
  }
});
