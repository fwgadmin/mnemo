import { kvGetItem } from '../storage/asyncStorageSafe';
import type { Note } from '../types';
import type { OutboxItem } from './outbox';

// v1 entries have no database provenance. Never put these in a sync queue,
// even if the currently saved connection has a matching workspace name.
export async function legacyDrafts(): Promise<{ copies: Note[]; deletes: number }> {
  const raw = await kvGetItem('mnemo_v1_outbox');
  const items: OutboxItem[] = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(items)) throw new Error('Cannot read previous changes');
  const copies = new Map<string, Note>();
  let deletes = 0;
  for (const item of items) {
    if (item?.v !== 1 || typeof item.tenantId !== 'string') throw new Error('Unrecognized change');
    if (item.kind === 'delete') {
      deletes++;
      continue;
    }
    const input = item.input;
    if (!input?.id || !['create', 'update'].includes(item.kind)) throw new Error('Unrecognized change');
    const id = 'legacy-' + JSON.stringify([item.tenantId, input.id]);
    const prior = copies.get(id);
    copies.set(id, {
      id, ref: 0, tenantId: 'default', links: [],
      hideHeader: input.hideHeader ?? prior?.hideHeader ?? false,
      created: prior?.created ?? item.at, modified: item.at,
      title: input.title ?? prior?.title ?? 'Recovered note',
      body: input.body ?? prior?.body ?? '',
      tags: input.tags ?? prior?.tags ?? ['Recovered'],
    });
  }
  return { copies: [...copies.values()], deletes };
}
