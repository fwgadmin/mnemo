/**
 * Import / sync markdown files from a workspace folder into the vault (category `Workspace/…`).
 */
import * as fs from 'fs';
import * as path from 'path';
import { parseMarkdownImport } from './markdownImport';
import type { INoteStore } from '../shared/types';
import { tagsForCategoryPath } from './cliCategory';
import { refreshOutgoingLinksAfterBodyWrites } from './noteOutgoingLinks';

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'out',
  '.next',
  'target',
]);

export interface WorkspaceSyncResult {
  imported: number;
  updated: number;
}

function workspaceCategoryTag(rootAbs: string, absFile: string): string {
  const relDir = path.relative(rootAbs, path.dirname(absFile));
  if (!relDir || relDir === '.') return 'Workspace';
  const posix = relDir.split(path.sep).join('/');
  return `Workspace/${posix}`;
}

function walkMarkdownFiles(rootAbs: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const abs = path.join(rootAbs, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIR_NAMES.has(ent.name)) continue;
      walkMarkdownFiles(abs, out);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
      out.push(abs);
    }
  }
}

type ImportMaps = Record<string, Record<string, string>>;

function loadMaps(mapPath: string, pending: Set<string>, legacyRoot?: string): ImportMaps {
  try {
    const raw = fs.readFileSync(mapPath, 'utf-8');
    const j = JSON.parse(raw) as { version?: number; roots?: ImportMaps; pending?: string[]; files?: Record<string, string> };
    if (Array.isArray(j.pending)) for (const root of j.pending) pending.add(root);
    if (j.version === 2 && j.roots && typeof j.roots === 'object') return j.roots;
    if (legacyRoot && j.files && typeof j.files === 'object') return { [path.resolve(legacyRoot)]: j.files };
  } catch {
    /* missing */
  }
  return {};
}

function saveMaps(mapPath: string, roots: ImportMaps, pending: Set<string>): void {
  fs.mkdirSync(path.dirname(mapPath), { recursive: true });
  fs.writeFileSync(mapPath, JSON.stringify({ version: 2, roots, pending: [...pending] }, null, 2), 'utf-8');
}

/**
 * Sync all markdown files recursively under rootAbs into the store.
 * Relative paths (posix) map to note ids in workspace-import-map.json.
 */
export async function syncWorkspaceFolder(
  store: INoteStore,
  rootAbs: string,
  mapPath: string,
  /** When set, new/updated notes use this tenant (inherit workspaces). */
  tenantId?: string,
  previousRoot: string = rootAbs,
): Promise<WorkspaceSyncResult> {
  const rootResolved = path.resolve(rootAbs);
  if (!fs.existsSync(rootResolved) || !fs.statSync(rootResolved).isDirectory()) {
    throw new Error(`Not a directory: ${rootResolved}`);
  }

  const filesAbs: string[] = [];
  walkMarkdownFiles(rootResolved, filesAbs);
  filesAbs.sort((a, b) => a.localeCompare(b));

  // Relative paths only identify notes within their original folder.
  const pending = new Set<string>();
  const roots = loadMaps(mapPath, pending, previousRoot);
  const map = roots[rootResolved] ??= {};
  let imported = 0;
  let updated = 0;
  const touchedIds: string[] = [];
  let titlesChanged = false;
  const tenant = tenantId ?? 'default';

  const seen = new Set<string>();

  for (const abs of filesAbs) {
    const rel = path.relative(rootResolved, abs).split(path.sep).join('/');
    seen.add(rel);
    let raw: string;
    try {
      raw = fs.readFileSync(abs, 'utf-8');
    } catch {
      continue;
    }
    const ext = path.extname(abs);
    const fallbackTitle = path.basename(abs, ext) || 'Untitled';
    const { title, body } = parseMarkdownImport(raw, fallbackTitle);
    const cat = workspaceCategoryTag(rootResolved, abs);
    const tags = tagsForCategoryPath(cat, []);

    const existingId = map[rel];
    if (existingId) {
      const existing = await store.read(existingId);
      if (existing && existing.tenantId === tenant && existing.kind === 'markdown') {
        if (existing.title !== title) titlesChanged = true;
        if (existing.title === title && existing.body === body &&
            existing.tags.length === tags.length && tags.every((tag, i) => tag === existing.tags[i])) continue;
        await store.update({ id: existingId, title, body, tags });
        touchedIds.push(existingId);
        updated++;
        continue;
      }
      delete map[rel];
    }

    const created = await store.create({ title, body, tags, tenantId });
    map[rel] = created.id;
    touchedIds.push(created.id);
    imported++;
  }

  for (const rel of Object.keys(map)) {
    if (!seen.has(rel)) {
      delete map[rel];
    }
  }

  const retry = pending.has(rootResolved);
  if (touchedIds.length) pending.add(rootResolved);
  saveMaps(mapPath, roots, pending);
  if (pending.has(rootResolved)) {
    // A previously unresolved link in an unchanged file can now have a target.
    const refresh = retry || imported || titlesChanged ? Object.values(map) : touchedIds;
    await refreshOutgoingLinksAfterBodyWrites(store, refresh, tenant);
    pending.delete(rootResolved);
    saveMaps(mapPath, roots, pending);
  }
  return { imported, updated };
}
