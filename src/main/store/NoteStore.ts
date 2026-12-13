import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import type {
  Note,
  NoteListItem,
  CreateNoteInput,
  UpdateNoteInput,
  SaveNoteInput,
  SaveNoteResult,
  SearchResult,
  INoteStore,
  VaultSnapshot,
  SyncResult,
  SyncNoteRow,
  NoteTombstoneRow,
  CategoryMoveInput,
  BulkMutationResult,
} from '../../shared/types';
import { normalizeNoteKind } from '../../shared/types';
import {
  categoryPathForMutation,
  normalizeCategoryMutationPath,
  tagsForCategoryMove,
} from '../../shared/categoryMutation';
import {
  ftsMatchFromUserQuery,
  likeWordsFromUserQuery,
  snippetForSearchResult,
} from '../../shared/searchQuery';
import { parseStoredTags } from '../../shared/noteTags';
import { migrateLocalNoteDatabase } from './migrations';
import { nextRevision } from './revision';
import { serializeNoteMarkdown } from './noteMarkdown';
import type { AttachmentMeta, PutAttachmentInput, StoredAttachment, SyncAttachmentRow } from '../../shared/types';
import { extensionForAttachmentMime, isAttachmentHash } from '../../shared/attachments';
import { assembleAttachmentChunks, sha256Hex, splitAttachmentChunks } from './attachmentData';

/**
 * `ref` for a note arriving from another store. Refs are per-store display numbers, so two devices can mint the
 * same ref offline: keep the incoming ref when it is free in that tenant, otherwise take the next free one.
 * Updates keep the receiving store's existing ref (see ON CONFLICT clauses) so numbers never shuffle.
 * Args (in order): ref, tenant_id, ref, id, tenant_id, ref — see {@link syncRefArgs}.
 */
export const SYNC_REF_SQL = `(CASE
  WHEN ? IS NULL OR EXISTS (SELECT 1 FROM notes AS o WHERE o.tenant_id = ? AND o.ref = ? AND o.id <> ?)
  THEN (SELECT COALESCE(MAX(m.ref), 0) + 1 FROM notes AS m WHERE m.tenant_id = ?)
  ELSE ?
END)`;

export function syncRefArgs(n: Pick<SyncNoteRow, 'id' | 'tenant_id' | 'ref'>): Array<string | number | null> {
  return [n.ref, n.tenant_id, n.ref, n.id, n.tenant_id, n.ref];
}

/** Local SQLite-backed store (offline, default). */
export class LocalNoteStore implements INoteStore {
  private db: Database.Database;
  private vaultPath: string;

  constructor(dbPath: string, vaultPath: string) {
    this.vaultPath = vaultPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    if (vaultPath) fs.mkdirSync(vaultPath, { recursive: true });

    this.db = new Database(dbPath);
    try {
      this.db.pragma('foreign_keys = ON');
      migrateLocalNoteDatabase(this.db, dbPath);
      this.db.pragma('journal_mode = WAL');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  create(input: CreateNoteInput): Promise<Note> {
    const now = new Date().toISOString();
    const id = uuidv4();
    const tenantId = input.tenantId ?? 'default';
    const tags = input.tags ?? [];
    const hideHeader = input.hideHeader ? 1 : 0;

    /** Single statement so MAX(ref)+1 and INSERT are atomic (same as Turso). */
    this.db
      .prepare(
        `INSERT INTO notes (id, title, body, tags, tenant_id, created_at, updated_at, ref, hide_header, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(ref), 0) + 1 FROM notes AS n WHERE n.tenant_id = ?), ?, ?)`,
      )
      .run(id, input.title, input.body, JSON.stringify(tags), tenantId, now, now, tenantId, hideHeader, normalizeNoteKind(input.kind));

    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as any;
    if (!row) return Promise.reject(new Error('NoteStore.create: inserted row not found'));
    const note = this.rowToNote(row);
    this.writeMdFile(note);
    return Promise.resolve(note);
  }

  read(id: string): Promise<Note | null> {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as any;
    if (!row) return Promise.resolve(null);
    return Promise.resolve(this.rowToNote(row));
  }

  readByRef(ref: number, tenantId: string = 'default'): Promise<Note | null> {
    const row = this.db.prepare('SELECT * FROM notes WHERE tenant_id = ? AND ref = ?').get(tenantId, ref) as any;
    if (!row) return Promise.resolve(null);
    return Promise.resolve(this.rowToNote(row));
  }

  async update(input: UpdateNoteInput): Promise<Note | null> {
    const existing = await this.read(input.id);
    if (!existing) return null;

    const now = nextRevision(existing.modified);
    const title = input.title ?? existing.title;
    const body = input.body ?? existing.body;
    const tags = input.tags ?? existing.tags;
    const hideHeader = input.hideHeader !== undefined ? input.hideHeader : existing.hideHeader;

    this.db.prepare(`
      UPDATE notes SET title = ?, body = ?, tags = ?, updated_at = ?, hide_header = ? WHERE id = ?
    `).run(title, body, JSON.stringify(tags), now, hideHeader ? 1 : 0, input.id);

    const note: Note = {
      ...existing,
      ref: existing.ref,
      title,
      body,
      tags,
      modified: now,
      hideHeader,
    };

    this.writeMdFile(note);
    return note;
  }

  async save(input: SaveNoteInput, targetIds: string[]): Promise<SaveNoteResult> {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(input.id) as any;
    if (!row) return { status: 'not-found' };
    const existing = this.rowToNote(row);
    if (existing.modified !== input.expectedModified) return { status: 'conflict', current: existing };

    const modified = nextRevision(existing.modified);
    const note: Note = {
      ...existing,
      title: input.title ?? existing.title,
      body: input.body ?? existing.body,
      tags: input.tags ?? existing.tags,
      hideHeader: input.hideHeader ?? existing.hideHeader,
      modified,
      links: [...new Set(targetIds)].filter(id => id !== input.id),
    };
    const saveTransaction = this.db.transaction(() => {
      const updated = this.db.prepare(`
        UPDATE notes SET title = ?, body = ?, tags = ?, updated_at = ?, hide_header = ?
        WHERE id = ? AND updated_at = ?
      `).run(
        note.title,
        note.body,
        JSON.stringify(note.tags),
        modified,
        note.hideHeader ? 1 : 0,
        note.id,
        input.expectedModified,
      );
      if (updated.changes !== 1) throw new Error('STALE_NOTE_REVISION');
      this.db.prepare('DELETE FROM note_links WHERE source_id = ?').run(note.id);
      const insertLink = this.db.prepare(
        'INSERT OR IGNORE INTO note_links (source_id, target_id) VALUES (?, ?)',
      );
      for (const targetId of note.links) insertLink.run(note.id, targetId);
    });
    try {
      saveTransaction();
    } catch (error) {
      if (error instanceof Error && error.message === 'STALE_NOTE_REVISION') {
        const current = await this.read(input.id);
        return current ? { status: 'conflict', current } : { status: 'not-found' };
      }
      throw error;
    }
    this.writeMdFile(note);
    return {
      status: 'saved',
      note,
      listItem: {
        ref: note.ref,
        id: note.id,
        title: note.title,
        tags: note.tags,
        created: note.created,
        modified: note.modified,
        snippet: note.body.slice(0, 120),
        hideHeader: note.hideHeader,
        kind: note.kind,
      },
    };
  }

  async moveCategoryPrefix(
    input: CategoryMoveInput,
    tenantId: string = 'default',
  ): Promise<BulkMutationResult> {
    const notes = await this.listNotes(tenantId);
    const hasAssigned = notes.some(note => !!normalizeCategoryMutationPath(note.tags[0] ?? ''));
    const updates = notes.flatMap(note => {
      const currentPath = categoryPathForMutation(note.tags, hasAssigned);
      const tags = tagsForCategoryMove(
        note.tags,
        currentPath,
        input.sourcePath,
        input.targetPath,
        input.includeDescendants,
      );
      if (!tags) return [];
      const modified = nextRevision(note.modified);
      return [{ note: { ...note, tags, modified } }];
    });
    if (updates.length === 0) return { requested: 0, affected: 0, affectedIds: [], failures: [], changes: [] };
    const update = this.db.prepare(
      'UPDATE notes SET tags = ?, updated_at = ? WHERE id = ? AND tenant_id = ?',
    );
    try {
      this.db.transaction(() => {
        for (const { note } of updates) {
          const result = update.run(JSON.stringify(note.tags), note.modified, note.id, tenantId);
          if (result.changes !== 1) throw new Error(`Note ${note.id} changed during category move.`);
        }
      })();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        requested: updates.length,
        affected: 0,
        affectedIds: [],
        failures: updates.map(({ note }) => ({ id: note.id, error: message })),
        changes: [],
      };
    }
    const failures: BulkMutationResult['failures'] = [];
    for (const { note } of updates) {
      try {
        this.writeMdFile(note);
      } catch (error) {
        failures.push({ id: note.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return {
      requested: updates.length,
      affected: updates.length,
      affectedIds: updates.map(({ note }) => note.id),
      failures,
      changes: updates.map(({ note }) => ({ id: note.id, modified: note.modified, tags: note.tags })),
    };
  }

  async deleteNotes(ids: string[], tenantId: string = 'default'): Promise<BulkMutationResult> {
    const requestedIds = [...new Set(ids)];
    if (requestedIds.length === 0) return { requested: 0, affected: 0, affectedIds: [], failures: [], changes: [] };
    const rows = this.db.prepare('SELECT id, updated_at FROM notes WHERE tenant_id = ?')
      .all(tenantId) as Array<{ id: string; updated_at: string }>;
    const existing = new Map(rows.map(row => [row.id, row.updated_at]));
    const found = requestedIds.filter(id => existing.has(id));
    const failures = requestedIds
      .filter(id => !existing.has(id))
      .map(id => ({ id, error: 'Note not found in the active workspace.' }));
    const tombstone = this.db.prepare(`
      INSERT INTO note_tombstones (id, tenant_id, deleted_at) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET tenant_id = excluded.tenant_id, deleted_at = excluded.deleted_at
      WHERE excluded.deleted_at > note_tombstones.deleted_at
    `);
    const remove = this.db.prepare('DELETE FROM notes WHERE id = ? AND tenant_id = ?');
    try {
      this.db.transaction(() => {
        for (const id of found) {
          tombstone.run(id, tenantId, nextRevision(existing.get(id)!));
          if (remove.run(id, tenantId).changes !== 1) throw new Error(`Note ${id} changed during deletion.`);
        }
      })();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        requested: requestedIds.length,
        affected: 0,
        affectedIds: [],
        failures: [...failures, ...found.map(id => ({ id, error: message }))],
        changes: [],
      };
    }
    for (const id of found) {
      try {
        const filePath = path.join(this.vaultPath, `${id}.md`);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (error) {
        failures.push({ id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return {
      requested: requestedIds.length,
      affected: found.length,
      affectedIds: found,
      failures,
      changes: [],
    };
  }

  delete(id: string): Promise<boolean> {
    const row = this.db.prepare('SELECT tenant_id, updated_at FROM notes WHERE id = ?').get(id) as
      | { tenant_id: string; updated_at: string }
      | undefined;
    if (!row) return Promise.resolve(false);
    const deletedAt = nextRevision(row.updated_at);
    const result = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO note_tombstones (id, tenant_id, deleted_at) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET tenant_id = excluded.tenant_id, deleted_at = excluded.deleted_at
        WHERE excluded.deleted_at > note_tombstones.deleted_at
      `).run(id, row.tenant_id, deletedAt);
      return this.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
    })();
    if (result.changes > 0) {
      const filePath = path.join(this.vaultPath, `${id}.md`);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }

  list(tenantId: string = 'default'): Promise<NoteListItem[]> {
    const rows = this.db.prepare(
      'SELECT ref, id, title, substr(body, 1, 120) AS snippet, tags, created_at, updated_at, hide_header, kind FROM notes WHERE tenant_id = ? ORDER BY updated_at DESC'
    ).all(tenantId) as any[];

    return Promise.resolve(rows.map(row => ({
      ref: row.ref,
      id: row.id,
      title: row.title,
      tags: parseStoredTags(row.tags),
      created: row.created_at,
      modified: row.updated_at,
      snippet: row.snippet,
      hideHeader: (row.hide_header ?? 0) === 1,
      kind: normalizeNoteKind(row.kind),
    })));
  }

  listNotes(tenantId: string = 'default'): Promise<Note[]> {
    const rows = this.db
      .prepare('SELECT * FROM notes WHERE tenant_id = ? ORDER BY updated_at DESC')
      .all(tenantId) as any[];
    const links = this.db
      .prepare(`
        SELECT nl.source_id, nl.target_id
        FROM note_links nl
        JOIN notes n ON n.id = nl.source_id
        JOIN notes target ON target.id = nl.target_id AND target.tenant_id = n.tenant_id
        WHERE n.tenant_id = ?
      `)
      .all(tenantId) as Array<{ source_id: string; target_id: string }>;
    const bySource = new Map<string, string[]>();
    for (const link of links) {
      const targets = bySource.get(link.source_id) ?? [];
      targets.push(link.target_id);
      bySource.set(link.source_id, targets);
    }
    return Promise.resolve(rows.map(row => this.rowToNote(row, bySource.get(row.id) ?? [])));
  }

  search(query: string, tenantId: string = 'default'): Promise<SearchResult[]> {
    if (!query.trim()) return Promise.resolve([]);
    const fts = ftsMatchFromUserQuery(query);
    if (!fts) return Promise.resolve([]);

    const mapRow = (row: any, rank: number): SearchResult => ({
      ref: row.ref,
      id: row.id,
      title: row.title,
      tags: parseStoredTags(row.tags),
      created: row.created_at,
      modified: row.updated_at,
      snippet: snippetForSearchResult(row.title, row.body, query),
      rank,
      hideHeader: (row.hide_header ?? 0) === 1,
      kind: normalizeNoteKind(row.kind),
    });

    try {
      const rows = this.db.prepare(`
        SELECT n.ref, n.id, n.title, n.body, n.tags, n.created_at, n.updated_at,
               n.hide_header, n.kind, notes_fts.rank
        FROM notes_fts
        JOIN notes n ON n.rowid = notes_fts.rowid
        WHERE notes_fts MATCH ?
          AND n.tenant_id = ?
        ORDER BY notes_fts.rank
        LIMIT 50
      `).all(fts, tenantId) as any[];
      return Promise.resolve(rows.map(row => mapRow(row, row.rank)));
    } catch {
      const words = likeWordsFromUserQuery(query);
      if (words.length === 0) return Promise.resolve([]);
      const conds = words
        .map(() => '(INSTR(LOWER(title), LOWER(?)) > 0 OR INSTR(LOWER(body), LOWER(?)) > 0)')
        .join(' AND ');
      const args: string[] = [tenantId];
      for (const w of words) {
        args.push(w, w);
      }
      const rows = this.db
        .prepare(
          `SELECT ref, id, title, body, tags, created_at, updated_at, hide_header, kind FROM notes
           WHERE tenant_id = ? AND ${conds}
           LIMIT 50`,
        )
        .all(...args) as any[];
      return Promise.resolve(rows.map((row, i) => mapRow(row, i)));
    }
  }

  getBacklinks(noteId: string): Promise<NoteListItem[]> {
    const rows = this.db.prepare(`
      SELECT n.ref, n.id, n.title, substr(n.body, 1, 120) AS snippet, n.tags, n.created_at, n.updated_at
      FROM note_links nl
      JOIN notes n ON n.id = nl.source_id
      JOIN notes target ON target.id = nl.target_id AND target.tenant_id = n.tenant_id
      WHERE nl.target_id = ?
      ORDER BY n.updated_at DESC
    `).all(noteId) as any[];

    return Promise.resolve(rows.map(row => ({
      ref: row.ref,
      id: row.id,
      title: row.title,
      tags: parseStoredTags(row.tags),
      created: row.created_at,
      modified: row.updated_at,
      snippet: row.snippet,
    })));
  }

  updateLinks(sourceId: string, targetIds: string[]): Promise<void> {
    return this.updateLinksBatch([{ sourceId, targetIds }]);
  }

  updateLinksBatch(updates: Array<{ sourceId: string; targetIds: string[] }>): Promise<void> {
    if (updates.length === 0) return Promise.resolve();
    const del = this.db.prepare('DELETE FROM note_links WHERE source_id = ?');
    const ins = this.db.prepare('INSERT OR IGNORE INTO note_links (source_id, target_id) VALUES (?, ?)');

    const transaction = this.db.transaction(() => {
      for (const { sourceId, targetIds } of updates) {
        del.run(sourceId);
        for (const targetId of targetIds) {
          ins.run(sourceId, targetId);
        }
      }
    });
    transaction();
    return Promise.resolve();
  }

  /** Resolve a title to a note ID (for wikilink targets) */
  resolveTitle(title: string, tenantId: string = 'default'): Promise<string | null> {
    const row = this.db.prepare(
      'SELECT id FROM notes WHERE title = ? AND tenant_id = ? LIMIT 1'
    ).get(title, tenantId) as any;
    return Promise.resolve(row?.id ?? null);
  }

  getAllLinks(tenantId: string = 'default'): Promise<Array<{ source: string; target: string }>> {
    const rows = this.db.prepare(`
      SELECT nl.source_id as source, nl.target_id as target
      FROM note_links nl
      JOIN notes n ON n.id = nl.source_id
      JOIN notes target ON target.id = nl.target_id AND target.tenant_id = n.tenant_id
      WHERE n.tenant_id = ?
    `).all(tenantId) as any[];
    return Promise.resolve(rows as Array<{ source: string; target: string }>);
  }

  getVaultSnapshot(tenantId: string = 'default'): Promise<VaultSnapshot> {
    const row = this.db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM notes WHERE tenant_id = ?) AS note_count,
        (SELECT MAX(updated_at) FROM notes WHERE tenant_id = ?) AS max_u,
        (SELECT COUNT(*) FROM note_links nl INNER JOIN notes n ON n.id = nl.source_id WHERE n.tenant_id = ?) AS link_count,
        (SELECT COALESCE(SUM(LENGTH(body) + LENGTH(title) + LENGTH(tags)), 0) FROM notes WHERE tenant_id = ?) AS content_bytes
    `).get(tenantId, tenantId, tenantId, tenantId) as {
      note_count: number;
      max_u: string | null;
      link_count: number;
      content_bytes: number;
    };
    return Promise.resolve({
      noteCount: row.note_count,
      maxUpdatedAt: row.max_u,
      linkCount: row.link_count,
      contentBytes: row.content_bytes,
      appKvMaxUpdatedAt: null,
    });
  }

  listDistinctTenantIds(): Promise<string[]> {
    const rows = this.db.prepare('SELECT DISTINCT tenant_id FROM notes').all() as { tenant_id: string }[];
    return Promise.resolve(rows.map(r => r.tenant_id));
  }

  getNoteCountsByTenant(): Promise<Record<string, number>> {
    const rows = this.db
      .prepare('SELECT tenant_id, COUNT(*) AS c FROM notes GROUP BY tenant_id')
      .all() as { tenant_id: string; c: number }[];
    const out: Record<string, number> = {};
    for (const row of rows) {
      out[row.tenant_id] = Number(row.c);
    }
    return Promise.resolve(out);
  }

  /**
   * Merge remote/libSQL rows into this SQLite file and mirror .md files for affected notes.
   * Last-write-wins across note updates and deletion tombstones. Links are replaced exactly for accepted source notes.
   */
  async importNotesFromRemote(
    notes: SyncNoteRow[],
    links: Array<{ source_id: string; target_id: string }>,
    tombstones: NoteTombstoneRow[] = [],
  ): Promise<SyncResult> {
    if (notes.length === 0 && links.length === 0 && tombstones.length === 0) {
      return { synced: 0, skipped: 0 };
    }

    const upsert = this.db.prepare(`
      INSERT INTO notes (id, title, body, tags, tenant_id, created_at, updated_at, ref, hide_header, kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ${SYNC_REF_SQL}, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title       = excluded.title,
        body        = excluded.body,
        tags        = excluded.tags,
        updated_at  = excluded.updated_at,
        ref         = COALESCE(notes.ref, excluded.ref),
        hide_header = excluded.hide_header
      WHERE excluded.updated_at > notes.updated_at
    `);

    let applied = 0;
    let skipped = 0;
    const acceptedSources = new Set<string>();
    const deletedIds = new Set<string>();
    const getNoteVersion = this.db.prepare('SELECT updated_at FROM notes WHERE id = ?');
    const getTombstoneVersion = this.db.prepare('SELECT deleted_at FROM note_tombstones WHERE id = ?');
    const upsertTombstone = this.db.prepare(`
      INSERT INTO note_tombstones (id, tenant_id, deleted_at) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET tenant_id = excluded.tenant_id, deleted_at = excluded.deleted_at
      WHERE excluded.deleted_at > note_tombstones.deleted_at
    `);
    const deleteNote = this.db.prepare('DELETE FROM notes WHERE id = ?');
    const deleteTombstone = this.db.prepare('DELETE FROM note_tombstones WHERE id = ? AND deleted_at < ?');
    const deleteLinks = this.db.prepare('DELETE FROM note_links WHERE source_id = ?');
    const insertLink = this.db.prepare(
      'INSERT OR IGNORE INTO note_links (source_id, target_id) VALUES (?, ?)',
    );

    this.db.transaction(() => {
      for (const tombstone of tombstones) {
        const note = getNoteVersion.get(tombstone.id) as { updated_at: string } | undefined;
        if (note && note.updated_at > tombstone.deleted_at) {
          skipped += 1;
          continue;
        }
        const info = upsertTombstone.run(tombstone.id, tombstone.tenant_id, tombstone.deleted_at);
        if (info.changes > 0) applied += 1;
        else skipped += 1;
        if (!note || tombstone.deleted_at < note.updated_at) continue;
        deleteNote.run(tombstone.id);
        deletedIds.add(tombstone.id);
      }

      for (const n of notes) {
        const tombstone = getTombstoneVersion.get(n.id) as { deleted_at: string } | undefined;
        if (tombstone && tombstone.deleted_at >= n.updated_at) {
          skipped += 1;
          continue;
        }
        const existing = getNoteVersion.get(n.id) as { updated_at: string } | undefined;
        if (existing && existing.updated_at > n.updated_at) {
          skipped += 1;
          continue;
        }
        acceptedSources.add(n.id);
        deleteTombstone.run(n.id, n.updated_at);
        const info = upsert.run(
          n.id,
          n.title,
          n.body,
          n.tags,
          n.tenant_id,
          n.created_at,
          n.updated_at,
          ...syncRefArgs(n),
          n.hide_header ?? 0,
          normalizeNoteKind(n.kind),
        );
        if (info.changes > 0) applied += 1;
        else skipped += 1;
      }

      for (const sourceId of acceptedSources) deleteLinks.run(sourceId);
      const existingIds = new Set(
        (this.db.prepare('SELECT id FROM notes').all() as { id: string }[]).map(row => row.id),
      );
      for (const link of links) {
        if (acceptedSources.has(link.source_id) && existingIds.has(link.target_id)) {
          insertLink.run(link.source_id, link.target_id);
        }
      }
    })();

    for (const id of deletedIds) {
      try {
        fs.unlinkSync(path.join(this.vaultPath, `${id}.md`));
      } catch {
        /* missing */
      }
    }

    for (const n of notes) {
      const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(n.id) as any;
      if (!row) continue;
      const note = this.rowToNote(row);
      this.writeMdFile(note);
    }

    return { synced: applied, skipped };
  }

  async purgeTenantNotes(tenantId: string): Promise<void> {
    const ids = this.db.prepare('SELECT id FROM notes WHERE tenant_id = ?').all(tenantId) as { id: string }[];
    for (const { id } of ids) {
      try {
        fs.unlinkSync(path.join(this.vaultPath, `${id}.md`));
      } catch {
        /* missing */
      }
    }
    this.db.prepare('DELETE FROM notes WHERE tenant_id = ?').run(tenantId);
    this.db.prepare('DELETE FROM note_tombstones WHERE tenant_id = ?').run(tenantId);
    this.db.prepare('DELETE FROM attachment_chunks WHERE tenant_id = ?').run(tenantId);
    this.db.prepare('DELETE FROM attachments WHERE tenant_id = ?').run(tenantId);
  }

  // --- Attachments ---

  async putAttachment(input: PutAttachmentInput): Promise<AttachmentMeta> {
    const row: SyncAttachmentRow = {
      hash: sha256Hex(input.bytes),
      tenant_id: input.tenantId ?? 'default',
      mime: input.mime,
      size: input.bytes.byteLength,
      name: input.name,
      created_at: new Date().toISOString(),
    };
    const existing = this.readAttachmentRow(row.hash, row.tenant_id);
    if (existing) return attachmentRowToMeta(existing);
    this.writeAttachment(row, input.bytes);
    return attachmentRowToMeta(row);
  }

  async getAttachment(hash: string, tenantId = 'default'): Promise<StoredAttachment | null> {
    if (!isAttachmentHash(hash)) return null;
    const row = this.db
      .prepare('SELECT hash, tenant_id, mime, size, name, chunk_count, created_at FROM attachments WHERE tenant_id = ? AND hash = ?')
      .get(tenantId, hash) as (SyncAttachmentRow & { chunk_count: number }) | undefined;
    if (!row) return null;
    const chunks = this.db
      .prepare('SELECT seq, data FROM attachment_chunks WHERE tenant_id = ? AND hash = ? ORDER BY seq')
      .all(tenantId, hash) as Array<{ seq: number; data: Buffer }>;
    const bytes = assembleAttachmentChunks(chunks, { hash, size: row.size, chunkCount: row.chunk_count });
    return bytes ? { meta: attachmentRowToMeta(row), bytes } : null;
  }

  async deleteAttachment(hash: string, tenantId = 'default'): Promise<boolean> {
    const row = this.readAttachmentRow(hash, tenantId);
    if (!row) return false;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM attachments WHERE tenant_id = ? AND hash = ?').run(tenantId, hash);
      this.db.prepare('DELETE FROM attachment_chunks WHERE tenant_id = ? AND hash = ?').run(tenantId, hash);
    })();
    removeAttachmentMirror(this.vaultPath, row);
    return true;
  }

  async listAttachmentRows(): Promise<SyncAttachmentRow[]> {
    return this.db
      .prepare('SELECT hash, tenant_id, mime, size, name, created_at FROM attachments')
      .all() as SyncAttachmentRow[];
  }

  async importAttachment(row: SyncAttachmentRow, bytes: Uint8Array): Promise<boolean> {
    if (!isAttachmentHash(row.hash) || sha256Hex(bytes) !== row.hash || bytes.byteLength !== row.size) return false;
    if (this.readAttachmentRow(row.hash, row.tenant_id)) return true;
    this.writeAttachment(row, bytes);
    return true;
  }

  private readAttachmentRow(hash: string, tenantId: string): SyncAttachmentRow | null {
    return (
      (this.db
        .prepare('SELECT hash, tenant_id, mime, size, name, created_at FROM attachments WHERE tenant_id = ? AND hash = ?')
        .get(tenantId, hash) as SyncAttachmentRow | undefined) ?? null
    );
  }

  /** Chunks first, metadata row last, in one transaction (metadata = "complete" marker). */
  private writeAttachment(row: SyncAttachmentRow, bytes: Uint8Array): void {
    const chunks = splitAttachmentChunks(bytes);
    this.db.transaction(() => {
      const insertChunk = this.db.prepare(
        'INSERT OR REPLACE INTO attachment_chunks (tenant_id, hash, seq, data) VALUES (?, ?, ?, ?)',
      );
      chunks.forEach((chunk, seq) => insertChunk.run(row.tenant_id, row.hash, seq, Buffer.from(chunk)));
      this.db
        .prepare('DELETE FROM attachment_chunks WHERE tenant_id = ? AND hash = ? AND seq >= ?')
        .run(row.tenant_id, row.hash, chunks.length);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO attachments (tenant_id, hash, mime, size, name, chunk_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(row.tenant_id, row.hash, row.mime, row.size, row.name, chunks.length, row.created_at);
    })();
    writeAttachmentMirror(this.vaultPath, row, bytes);
  }

  close(): void {
    this.db.close();
  }

  // --- Private helpers ---

  private rowToNote(row: any, links?: string[]): Note {
    return {
      id: row.id,
      ref: row.ref as number,
      title: row.title,
      body: row.body,
      tags: parseStoredTags(row.tags),
      created: row.created_at,
      modified: row.updated_at,
      tenantId: row.tenant_id,
      links: links ?? this.getLinksForNote(row.id),
      hideHeader: (row.hide_header ?? 0) === 1,
      kind: normalizeNoteKind(row.kind),
    };
  }

  private getLinksForNote(noteId: string): string[] {
    const rows = this.db.prepare(
      `SELECT nl.target_id FROM note_links nl JOIN notes n ON n.id = nl.source_id
         JOIN notes target ON target.id = nl.target_id AND target.tenant_id = n.tenant_id
         WHERE nl.source_id = ?`
    ).all(noteId) as any[];
    return rows.map(r => r.target_id);
  }

  private writeMdFile(note: Note): void {
    const filePath = path.join(this.vaultPath, `${note.id}.md`);
    fs.writeFileSync(filePath, serializeNoteMarkdown(note), 'utf-8');
  }
}

export function attachmentRowToMeta(row: SyncAttachmentRow): AttachmentMeta {
  return {
    hash: row.hash,
    tenantId: row.tenant_id,
    mime: row.mime,
    size: Number(row.size),
    name: row.name,
    created: row.created_at,
  };
}

export function removeAttachmentMirror(vaultPath: string | undefined, row: SyncAttachmentRow): void {
  if (!vaultPath) return;
  try {
    fs.unlinkSync(path.join(vaultPath, '_attachments', `${row.hash}.${extensionForAttachmentMime(row.mime)}`));
  } catch {
    /* missing */
  }
}

/** Best-effort copy into `<vault>/_attachments/` so the Markdown mirror stays self-contained. */
export function writeAttachmentMirror(vaultPath: string | undefined, row: SyncAttachmentRow, bytes: Uint8Array): void {
  if (!vaultPath) return;
  try {
    const dir = path.join(vaultPath, '_attachments');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${row.hash}.${extensionForAttachmentMime(row.mime)}`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, bytes);
  } catch {
    /* mirror is advisory; the database is the source of truth */
  }
}
