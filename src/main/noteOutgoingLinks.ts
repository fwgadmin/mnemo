/**
 * Outgoing link graph maintenance for main-process code paths (CLI, MCP, rename, import).
 * Mirrors renderer save logic in App.tsx handleUpdateNote + autolinkRecompute.
 */
import type { CreateNoteInput, Note, INoteStore, SaveNoteInput, SaveNoteResult } from '../shared/types';
import { extractWikilinks, parseWikilinkInner } from '../shared/wikilinks';
import { inferLinkTargetIds, mergeOutgoingLinkTargets } from '../shared/linkInference';
import { recomputeAutolinks } from './autolinkRecompute';

const WIKILINK_BODY_RE = /\[\[([^\]]+)\]\]/g;
const MAX_OUTGOING_LINKS_PER_NOTE = 500;

/** UUIDs, like numeric refs, must resolve inside the currently selected workspace. */
export async function readWorkspaceNote(store: INoteStore, id: string, tenantId: string): Promise<Note | null> {
  const note = await store.read(id);
  return note?.tenantId === tenantId ? note : null;
}

export async function setWorkspaceLinks(
  store: INoteStore, tenantId: string, sourceId: string, targetIds: string[],
): Promise<void> {
  const ids = new Set((await store.list(tenantId)).map(n => n.id));
  if (!ids.has(sourceId) || targetIds.some(id => !ids.has(id))) throw new Error('Note not found in this workspace.');
  await store.updateLinks(sourceId, [...new Set(targetIds)]);
}

/** Index Markdown on creation, including imports that may never be opened in the editor. */
export async function createNoteWithLinks(store: INoteStore, input: CreateNoteInput): Promise<Note> {
  const note = await store.create(input);
  if (note.kind !== 'markdown' || !note.body.trim()) return note;
  const links = await refreshOutgoingLinksForNote(store, note.id, note.tenantId);
  return { ...note, links };
}

/** Save note content and its exact outgoing graph from one preloaded title index. */
export async function saveNoteWithOutgoingLinks(
  store: INoteStore,
  input: SaveNoteInput,
  tenantId: string,
): Promise<SaveNoteResult> {
  const index = await store.list(tenantId);
  if (!index.some(n => n.id === input.id)) return { status: 'not-found' };
  const titleToId = new Map(index.map(note => [note.title, note.id]));
  const body = input.body ?? '';
  const explicitIds = extractWikilinks(body)
    .map(title => titleToId.get(title))
    .filter((id): id is string => !!id);
  const inferredIds = inferLinkTargetIds(
    body,
    input.id,
    index.map(note => ({ id: note.id, title: note.title, ref: note.ref })),
  );
  const targetIds = mergeOutgoingLinkTargets(explicitIds, inferredIds, input.id);
  if (targetIds.length > MAX_OUTGOING_LINKS_PER_NOTE) {
    throw new Error(`A note cannot save more than ${MAX_OUTGOING_LINKS_PER_NOTE} outgoing links.`);
  }
  return store.save(input, targetIds);
}

/**
 * Replace [[oldTitle]] and [[oldTitle|display]] when the target equals oldTitle (trimmed).
 */
export function replaceWikilinkTargetInBody(body: string, oldTitle: string, newTitle: string): string {
  const oldT = oldTitle.trim();
  const newT = newTitle.trim();
  if (oldT === newT) return body;
  return body.replace(WIKILINK_BODY_RE, (full, inner: string) => {
    const { target, display } = parseWikilinkInner(inner);
    if (target.trim() !== oldT) return full;
    const pipe = inner.indexOf('|');
    if (pipe === -1) {
      return `[[${newT}]]`;
    }
    return `[[${newT}|${display}]]`;
  });
}

/** Recompute note_links for one note from its body (wikilinks + inferred). */
export async function refreshOutgoingLinksForNote(
  store: INoteStore,
  noteId: string,
  tenantId: string,
): Promise<string[]> {
  const note = await readWorkspaceNote(store, noteId, tenantId);
  if (!note) return [];
  const list = await store.list(tenantId);
  const index = list.map((n) => ({ id: n.id, title: n.title, ref: n.ref }));
  const explicitIds: string[] = [];
  for (const t of extractWikilinks(note.body)) {
    const r = await store.resolveTitle(t, tenantId);
    if (r) explicitIds.push(r);
  }
  const inferredIds = inferLinkTargetIds(note.body, note.id, index);
  const targets = mergeOutgoingLinkTargets(explicitIds, inferredIds, note.id);
  await store.updateLinks(note.id, targets);
  return targets;
}

/** After bulk body writes, refresh edges for each affected note. */
export async function refreshOutgoingLinksAfterBodyWrites(
  store: INoteStore,
  noteIds: string[],
  tenantId: string,
): Promise<void> {
  const unique = [...new Set(noteIds)];
  for (const id of unique) {
    await refreshOutgoingLinksForNote(store, id, tenantId);
  }
}

/**
 * After a note's title changed in the DB: rewrite [[oldTitle]] wikilinks across the tenant,
 * then recompute all autolinks (fixes inferred title-mention edges when titles shift).
 */
export async function relocateWikilinksAfterTitleChange(
  store: INoteStore,
  oldTitle: string,
  newTitle: string,
  tenantId: string,
): Promise<void> {
  const oldT = oldTitle.trim();
  const newT = newTitle.trim();
  if (oldT === newT) return;

  const list = await store.list(tenantId);
  for (const item of list) {
    const note = await store.read(item.id);
    if (!note) continue;
    const nextBody = replaceWikilinkTargetInBody(note.body, oldT, newT);
    if (nextBody !== note.body) {
      await store.update({ id: note.id, body: nextBody });
    }
  }
  await recomputeAutolinks(store, false, tenantId);
}
