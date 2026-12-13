import { beforeEach, expect, it, vi } from 'vitest';
import { enqueueCreate, enqueueDelete, enqueueUpdate, flushOutbox } from '../apps/mnemo-mobile/src/sync/outbox';

const db = vi.hoisted(() => ({
  getNote: vi.fn(), createNote: vi.fn(), updateNote: vi.fn(), deleteNote: vi.fn(),
}));
let raw = '[]';
vi.mock('../apps/mnemo-mobile/src/storage/asyncStorageSafe', () => ({
  kvGetItem: async () => raw,
  kvSetItem: async (_key: string, data: string) => { raw = data; },
}));
vi.mock('../apps/mnemo-mobile/src/data/turso', () => db);
vi.mock('../apps/mnemo-mobile/src/data/noteLinks', () => ({ refreshOutgoingLinksForNote: vi.fn() }));

const client = {} as Parameters<typeof flushOutbox>[0];
beforeEach(() => {
  raw = '[]';
  vi.resetAllMocks();
  db.updateNote.mockResolvedValue({ id: 'n' });
});

it('keeps simultaneous edits separate across tenants and deletes stale drafts', async () => {
  await Promise.all([
    enqueueUpdate('first', { id: 'n', body: 'one' }),
    enqueueUpdate('second', { id: 'n', body: 'two' }),
  ]);
  await enqueueDelete('first', 'n');
  expect(await flushOutbox(client, 'first')).toEqual({ ok: 1, failed: 0 });
  expect(db.updateNote).not.toHaveBeenCalled();
  expect(JSON.parse(raw)).toMatchObject([{ tenantId: 'second', input: { body: 'two' } }]);
});

it('preserves a replacement draft queued while a previous one is uploading', async () => {
  await enqueueUpdate('t', { id: 'n', body: 'older' });
  db.updateNote.mockImplementationOnce(async () => {
    await enqueueUpdate('t', { id: 'n', body: 'newer' });
    return { id: 'n' };
  });
  await flushOutbox(client, 't');
  expect(JSON.parse(raw)).toMatchObject([{ input: { body: 'newer' } }]);
  await Promise.all([flushOutbox(client, 't'), flushOutbox(client, 't')]);
  expect(db.updateNote).toHaveBeenCalledTimes(2);
  expect(JSON.parse(raw)).toEqual([]);
});

it('retains failed creates and dependent updates, and retries a partial create without reinserting', async () => {
  await enqueueCreate('t', { id: 'n', title: 'New', body: '' });
  await enqueueUpdate('t', { id: 'n', body: 'draft' });
  db.createNote.mockRejectedValueOnce(new Error('offline'));
  expect(await flushOutbox(client, 't')).toEqual({ ok: 0, failed: 2 });
  expect(db.updateNote).not.toHaveBeenCalled();
  db.getNote.mockResolvedValue({ id: 'n', tenantId: 't' });
  expect(await flushOutbox(client, 't')).toEqual({ ok: 2, failed: 0 });
  expect(db.createNote).toHaveBeenCalledTimes(1);
  expect(JSON.parse(raw)).toEqual([]);
});

it('does not acknowledge an update when the store found no matching note', async () => {
  db.updateNote.mockResolvedValueOnce(null);
  await enqueueUpdate('t', { id: 'n', body: 'draft' });
  expect(await flushOutbox(client, 't')).toEqual({ ok: 0, failed: 1 });
  expect(JSON.parse(raw)).toHaveLength(1);
});
