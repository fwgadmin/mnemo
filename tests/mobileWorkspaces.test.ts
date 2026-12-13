import { expect, it, vi } from 'vitest';
import { databaseKey, discoverWorkspaces, workspaceList } from '../apps/mnemo-mobile/src/data/workspaces';
import { getBacklinks } from '../apps/mnemo-mobile/src/data/turso';
import {
  clearConnection, configuredWorkspace, loadConnection, saveConnection, saveWorkspace, usingDeviceNotes,
} from '../apps/mnemo-mobile/src/storage/connectionCredentials';

const db = 'notes.example';
const clientWith = (execute: ReturnType<typeof vi.fn>) => ({ execute }) as unknown as Parameters<typeof discoverWorkspaces>[0];

it('lists named and empty desktop workspaces alongside legacy tenants without leaking storage data', () => {
  const profiles = {
    workspaces: [
      { id: 'default', name: 'My notes' },
      { id: 'empty', name: 'Projects' },
      { id: 'same', name: 'Projects', storage: { mode: 'remote', tursoUrl: 'libsql://notes.example', tursoToken: 'private' } },
      { id: 'local', storage: { mode: 'sqlite' } },
      { id: 'other', storage: { mode: 'remote', libsqlUrl: 'https://other.example' } },
      { id: 'archived', archivedAt: '2026-01-01T00:00:00Z' },
      { id: 'invalid name' },
    ],
    deletedWorkspaceIds: ['gone'],
  };
  const rows = workspaceList(JSON.stringify(profiles),
    ['legacy', 'default', 'same', 'archived', 'local', 'gone', 'other', null, 'bad/id'], db);
  expect(rows).toEqual([
    { id: 'default', name: 'My notes / Projects' }, { id: 'empty', name: 'Projects' },
    { id: 'legacy', name: 'legacy' },
  ]);
  expect(workspaceList(JSON.stringify({ workspaces: rows }), [], db, true)).toEqual(rows);
  expect(databaseKey('libsql://user:pass@notes.example/?token=private')).toBe(db);
});

it('maps dedicated profiles to default on the same server and never to the profile ID', () => {
  const profiles = JSON.stringify({ workspaces: [
    { id: 'team', name: 'Team', storage: { mode: 'remote', libsqlUrl: 'https://notes.example/' } },
    { id: 'old', archivedAt: '2026-01-01', storage: { mode: 'remote', tursoUrl: 'libsql://notes.example' } },
  ] });
  expect(workspaceList(profiles, ['team', 'old'], db)).toEqual([{ id: 'default', name: 'Team' }]);
  expect(workspaceList(profiles, ['team', 'old'], 'different.example')).toEqual([{ id: 'default', name: 'Default' }]);
});

it('supports older databases but does not expose archived tenants after a failed profile read', async () => {
  const execute = vi.fn().mockRejectedValueOnce(new Error('no such table: app_kv'))
    .mockResolvedValueOnce({ rows: [{ tenant_id: 'team' }] });
  expect(await discoverWorkspaces(clientWith(execute), db)).toEqual([
    { id: 'default', name: 'Default' }, { id: 'team', name: 'team' },
  ]);
  expect(execute.mock.calls[0][0].args).toEqual(['workspace_profiles']);
  execute.mockRejectedValueOnce(new Error('offline'));
  await expect(discoverWorkspaces(clientWith(execute), db)).rejects.toThrow('offline');
  expect(execute).toHaveBeenCalledTimes(3);
});

it('keeps an empty manual workspace across switches without reviving a hidden profile', async () => {
  await saveConnection({ url: 'libsql://notes.example', token: 'test', tenantId: 'empty' });
  await saveWorkspace('other');
  await saveWorkspace(null);
  const manual = await configuredWorkspace('other');
  expect(manual).toBe('empty');
  const execute = vi.fn().mockResolvedValue({ rows: [] });
  const list = await discoverWorkspaces(clientWith(execute), db, manual);
  expect(list).toContainEqual({ id: 'empty', name: 'empty' });
  expect(workspaceList(JSON.stringify({ workspaces: list }), [], db, true)).toEqual(list);
  execute.mockResolvedValueOnce({ rows: [{ value: JSON.stringify({ deletedWorkspaceIds: ['empty'] }) }] });
  expect(await discoverWorkspaces(clientWith(execute), db, manual)).toEqual([{ id: 'default', name: 'Default' }]);
  await clearConnection();
});

it('remembers device mode without losing the last remote selection or credentials', async () => {
  const connection = { url: 'libsql://notes.example', token: 'test', tenantId: 'default' };
  await saveConnection(connection);
  await saveWorkspace('team');
  await saveWorkspace(null);
  expect(await usingDeviceNotes()).toBe(true);
  expect(await loadConnection()).toEqual({ ...connection, tenantId: 'team' });
  await saveWorkspace('device');
  expect(await usingDeviceNotes()).toBe(false);
  expect((await loadConnection())?.tenantId).toBe('device');
  await clearConnection();
  expect(await loadConnection()).toBeNull();
});

it('limits backlinks to the selected workspace', async () => {
  const execute = vi.fn().mockResolvedValue({ rows: [] });
  await getBacklinks(clientWith(execute), 'note', 'team');
  expect(execute).toHaveBeenCalledWith({
    sql: expect.stringContaining('n.tenant_id = ?'), args: ['note', 'team'],
  });
});
