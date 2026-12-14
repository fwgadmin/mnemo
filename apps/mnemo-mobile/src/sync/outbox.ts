import { storageKey, type DatabaseClient as Client } from '../data/database';
import { kvGetItem, kvSetItem } from '../storage/asyncStorageSafe';
import { createNote, deleteNote, getNote, updateNote } from '../data/turso';
import { refreshOutgoingLinksForNote } from '../data/noteLinks';
import type { CreateNoteInput, UpdateNoteInput } from '../types';

export type OutboxItem =
  | { v: 1; kind: 'update'; tenantId: string; input: UpdateNoteInput; at: string }
  | { v: 1; kind: 'create'; tenantId: string; input: CreateNoteInput & { id: string }; at: string }
  | { v: 1; kind: 'delete'; tenantId: string; id: string; at: string };

async function loadRaw(client: Client): Promise<OutboxItem[]> {
  const raw = await kvGetItem(storageKey(client, 'outbox'));
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Cannot read pending changes');
  return parsed;
}

async function saveRaw(client: Client, items: OutboxItem[]): Promise<void> {
  await kvSetItem(storageKey(client, 'outbox'), JSON.stringify(items));
}

// AsyncStorage has no atomic read/modify/write. Serialize local writes without
// blocking offline editing on a potentially slow network operation.
let storageTail = Promise.resolve();
function mutate(client: Client, change: (items: OutboxItem[]) => OutboxItem[]): Promise<void> {
  const write = storageTail.then(async () => saveRaw(client, change(await loadRaw(client))));
  storageTail = write.catch(() => {});
  return write;
}

function noteId(item: OutboxItem): string {
  return item.kind === 'delete' ? item.id : item.input.id;
}

function enqueue(client: Client, item: OutboxItem): Promise<void> {
  return mutate(client, items => [
    ...items.filter(old => old.tenantId !== item.tenantId || noteId(old) !== noteId(item) ||
      (item.kind !== 'delete' && item.kind !== old.kind)),
    item,
  ]);
}

export function enqueueUpdate(client: Client, tenantId: string, input: UpdateNoteInput): Promise<void> {
  return enqueue(client, { v: 1, kind: 'update', tenantId, input, at: new Date().toISOString() });
}

export function enqueueCreate(client: Client, tenantId: string, input: CreateNoteInput & { id: string }): Promise<void> {
  return enqueue(client, { v: 1, kind: 'create', tenantId, input: { ...input, tenantId }, at: new Date().toISOString() });
}

export function enqueueDelete(client: Client, tenantId: string, id: string): Promise<void> {
  return enqueue(client, { v: 1, kind: 'delete', tenantId, id, at: new Date().toISOString() });
}

async function drain(client: Client, tenantId: string): Promise<{ ok: number; failed: number }> {
  await storageTail;
  const items = await loadRaw(client);
  const sent = new Set<string>();
  const blocked = new Set<string>();
  let failed = 0;
  for (const item of items) {
    if (item.tenantId !== tenantId) continue;
    const id = noteId(item);
    if (blocked.has(id)) {
      failed++;
      continue;
    }
    try {
      if (item.kind === 'update') {
        const updated = await updateNote(client, item.input, tenantId);
        if (!updated) throw new Error('Note unavailable');
        await refreshOutgoingLinksForNote(client, id, tenantId);
      } else if (item.kind === 'create') {
        // The insert may already have succeeded before an interrupted link refresh.
        const existing = await getNote(client, id);
        if (existing && existing.tenantId !== tenantId) throw new Error('Note unavailable');
        if (!existing) await createNote(client, { ...item.input, tenantId });
        await refreshOutgoingLinksForNote(client, id, tenantId);
      } else {
        await deleteNote(client, id, tenantId, item.at);
      }
      sent.add(JSON.stringify(item));
    } catch {
      failed++;
      blocked.add(id);
    }
  }

  // A newer edit can replace an item while the original is in flight.
  if (sent.size) await mutate(client, current => current.filter(item => !sent.has(JSON.stringify(item))));
  return { ok: sent.size, failed };
}

let flushTail = Promise.resolve();
export function flushOutbox(client: Client, tenantId: string): Promise<{ ok: number; failed: number }> {
  const pending = flushTail.then(() => drain(client, tenantId));
  flushTail = pending.then(() => {}, () => {});
  return pending;
}
