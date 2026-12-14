import * as device from '../data/deviceNotes';
import type { DatabaseClient as Client } from '../data/database';
import { randomUUID } from '../lib/randomUUID';
import { createNote, deleteNote, getNote, listNotes, updateNote } from '../data/turso';
import { refreshOutgoingLinksForNote } from '../data/noteLinks';
import type { CreateNoteInput, Note, NoteListItem, UpdateNoteInput } from '../types';
import {
  loadNoteCache,
  loadNoteListCache,
  mergeNoteIntoListCache,
  removeNoteCache,
  removeNoteFromListCache,
  saveNoteCache,
  saveNoteListCache,
} from './noteCache';
import { enqueueCreate, enqueueDelete, enqueueUpdate, flushOutbox } from './outbox';

function fullUpdateFromNote(note: Note): UpdateNoteInput {
  return {
    id: note.id,
    title: note.title,
    body: note.body,
    tags: note.tags,
    hideHeader: note.hideHeader,
  };
}

/** Fetch list: network when possible; otherwise last cached list. */
export async function loadNotesWithFallback(
  client: Client | null,
  tenantId: string,
  isOnline: boolean,
): Promise<{ notes: NoteListItem[]; fromCache: boolean }> {
  if (!client) return { notes: await device.list(), fromCache: false };
  if (isOnline) {
    try {
      const rows = await listNotes(client, tenantId);
      await saveNoteListCache(client, tenantId, rows);
      return { notes: rows, fromCache: false };
    } catch {
      const cached = await loadNoteListCache(client, tenantId);
      return { notes: cached ?? [], fromCache: true };
    }
  }

  const cached = await loadNoteListCache(client, tenantId);
  return { notes: cached ?? [], fromCache: true };
}

/** Fetch one note: prefer remote when online; merge into cache. */
export async function loadNoteWithFallback(
  client: Client | null,
  tenantId: string,
  isOnline: boolean,
  noteId: string,
): Promise<Note | null> {
  if (!client) return device.read(noteId);
  if (isOnline) {
    try {
      const remote = await getNote(client, noteId);
      if (remote?.tenantId === tenantId) {
        await saveNoteCache(client, remote);
        return remote;
      }
    } catch {
      // fall through
    }
  }
  const cached = await loadNoteCache(client, tenantId, noteId);
  return cached?.tenantId === tenantId ? cached : null;
}

export async function persistNoteUpdate(
  client: Client | null,
  tenantId: string,
  isOnline: boolean,
  base: Note,
  patch: Partial<Pick<Note, 'title' | 'body' | 'tags' | 'hideHeader'>>,
): Promise<Note> {
  const now = new Date().toISOString();
  const merged: Note = {
    ...base,
    ...patch,
    title: patch.title ?? base.title,
    body: patch.body ?? base.body,
    tags: patch.tags ?? base.tags,
    hideHeader: patch.hideHeader ?? base.hideHeader,
    modified: now,
  };

  if (!client) return device.update(merged);
  if (base.tenantId !== tenantId) throw new Error('Workspace changed');
  await saveNoteCache(client, merged);
  await mergeNoteIntoListCache(client, tenantId, merged);

  const input = fullUpdateFromNote(merged);

  if (isOnline) {
    try {
      const updated = await updateNote(client, input, tenantId);
      if (!updated) throw new Error('Note unavailable');
      await refreshOutgoingLinksForNote(client, merged.id, tenantId);
      await saveNoteCache(client, updated);
      await mergeNoteIntoListCache(client, tenantId, updated);
      return updated;
    } catch {
      await enqueueUpdate(client, tenantId, input);
    }
  } else {
    await enqueueUpdate(client, tenantId, input);
  }

  return merged;
}

export async function persistNoteCreate(
  client: Client | null,
  tenantId: string,
  isOnline: boolean,
  opts?: { initialTitle?: string },
): Promise<{ note: Note; id: string }> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const title = opts?.initialTitle?.trim() || 'Untitled';

  const stub: Note = {
    id,
    ref: 0,
    title,
    body: '',
    tags: [],
    created: now,
    modified: now,
    tenantId,
    links: [],
    hideHeader: false,
  };

  if (!client) return { note: await device.create(stub), id };
  await saveNoteCache(client, stub);
  await mergeNoteIntoListCache(client, tenantId, stub);

  const createInput: CreateNoteInput & { id: string } = {
    id,
    title,
    body: '',
    tags: [],
    tenantId,
    hideHeader: false,
  };

  if (isOnline) {
    try {
      const created = await createNote(client, createInput);
      await refreshOutgoingLinksForNote(client, created.id, tenantId);
      await saveNoteCache(client, created);
      await mergeNoteIntoListCache(client, tenantId, created);
      return { note: created, id: created.id };
    } catch {
      await enqueueCreate(client, tenantId, createInput);
      return { note: stub, id };
    }
  } else {
    await enqueueCreate(client, tenantId, createInput);
    return { note: stub, id };
  }
}

export async function persistNoteDelete(
  client: Client | null,
  tenantId: string,
  isOnline: boolean,
  noteId: string,
): Promise<void> {
  if (!client) return device.remove(noteId);
  await removeNoteCache(client, tenantId, noteId);
  await removeNoteFromListCache(client, tenantId, noteId);

  if (isOnline) {
    try {
      await deleteNote(client, noteId, tenantId);
    } catch {
      await enqueueDelete(client, tenantId, noteId);
    }
  } else {
    await enqueueDelete(client, tenantId, noteId);
  }
}

export async function runFlushOutbox(client: Client, tenantId: string): Promise<{ ok: number; failed: number }> {
  return flushOutbox(client, tenantId);
}
