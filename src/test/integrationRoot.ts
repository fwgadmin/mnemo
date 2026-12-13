import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseTestRoot: string;
  }
}

// Native libSQL can hold file handles until the worker exits on Windows.
// Teardown in the parent after all workers exit, and report any cleanup failure.
export default function setup(project: TestProject) {
  const cache = path.resolve('node_modules', '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const root = fs.mkdtempSync(path.join(cache, 'mnemo-test-'));
  project.provide('databaseTestRoot', root);
  return () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
