import type { Client } from '@libsql/client/web';
import { kvGetItem, kvSetItem } from '../storage/asyncStorageSafe';
import { createNote, deleteNote, getNote, updateNote } from '../data/turso';
import { refreshOutgoingLinksForNote } from '../data/noteLinks';
import type { CreateNoteInput, UpdateNoteInput } from '../types';

const OUTBOX_KEY = 'mnemo_v1_outbox';

export type OutboxItem =
  | { v: 1; kind: 'update'; tenantId: string; input: UpdateNoteInput; at: string }
  | { v: 1; kind: 'create'; tenantId: string; input: CreateNoteInput & { id: string }; at: string }
  | { v: 1; kind: 'delete'; tenantId: string; id: string; at: string };

async function loadRaw(): Promise<OutboxItem[]> {
  const raw = await kvGetItem(OUTBOX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as OutboxItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveRaw(items: OutboxItem[]): Promise<void> {
  await kvSetItem(OUTBOX_KEY, JSON.stringify(items));
}

// AsyncStorage has no atomic read/modify/write. Serialize local writes without
// blocking offline editing on a potentially slow network operation.
let storageTail = Promise.resolve();
function mutate(change: (items: OutboxItem[]) => OutboxItem[]): Promise<void> {
  const write = storageTail.then(async () => saveRaw(change(await loadRaw())));
  storageTail = write.catch(() => {});
  return write;
}

function noteId(item: OutboxItem): string {
  return item.kind === 'delete' ? item.id : item.input.id;
}

function enqueue(item: OutboxItem): Promise<void> {
  return mutate(items => [
    ...items.filter(old => old.tenantId !== item.tenantId || noteId(old) !== noteId(item) ||
      (item.kind !== 'delete' && item.kind !== old.kind)),
    item,
  ]);
}

export function enqueueUpdate(tenantId: string, input: UpdateNoteInput): Promise<void> {
  return enqueue({ v: 1, kind: 'update', tenantId, input, at: new Date().toISOString() });
}

export function enqueueCreate(tenantId: string, input: CreateNoteInput & { id: string }): Promise<void> {
  return enqueue({ v: 1, kind: 'create', tenantId, input: { ...input, tenantId }, at: new Date().toISOString() });
}

export function enqueueDelete(tenantId: string, id: string): Promise<void> {
  return enqueue({ v: 1, kind: 'delete', tenantId, id, at: new Date().toISOString() });
}

async function drain(client: Client, tenantId: string): Promise<{ ok: number; failed: number }> {
  await storageTail;
  const items = await loadRaw();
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
  if (sent.size) await mutate(current => current.filter(item => !sent.has(JSON.stringify(item))));
  return { ok: sent.size, failed };
}

let flushTail = Promise.resolve();
export function flushOutbox(client: Client, tenantId: string): Promise<{ ok: number; failed: number }> {
  const pending = flushTail.then(() => drain(client, tenantId));
  flushTail = pending.then(() => {}, () => {});
  return pending;
}
