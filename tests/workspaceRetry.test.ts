import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { syncWorkspaceFolder } from '../src/main/workspaceImport';
import { refreshOutgoingLinksAfterBodyWrites } from '../src/main/noteOutgoingLinks';
import type { INoteStore } from '../src/shared/types';

vi.mock('../src/main/noteOutgoingLinks', () => ({ refreshOutgoingLinksAfterBodyWrites: vi.fn() }));

it('retries a failed link refresh without rewriting unchanged Markdown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mnemo-retry-'));
  try {
    const create = vi.fn(async input => ({ ...input, id: 'one', kind: 'markdown', tenantId: 'default' }));
    const store = { create, read: () => create.mock.results[0].value } as unknown as INoteStore;
    writeFileSync(join(dir, 'one.md'), 'hello');
    const sync = () => syncWorkspaceFolder(store, dir, join(dir, 'map.json'));
    vi.mocked(refreshOutgoingLinksAfterBodyWrites).mockRejectedValueOnce(new Error('offline'));
    await expect(sync()).rejects.toThrow('offline');
    await expect(sync()).resolves.toEqual({ imported: 0, updated: 0 });
    await sync();
    expect(create).toHaveBeenCalledTimes(1);
    expect(refreshOutgoingLinksAfterBodyWrites).toHaveBeenCalledTimes(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
