// Temporary folders that go away again, also when a run is interrupted.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folders = new Set();

export function temporaryFolder(purpose) {
  const folder = mkdtempSync(join(tmpdir(), `snap-vanish-e2e-${purpose}-`));
  folders.add(folder);
  return folder;
}

export function removeFolder(folder) {
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  folders.delete(folder);
}

// Ctrl-C and a cancelled run end a process without an 'exit' event by default.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(1));
process.once('exit', () => { for (const folder of folders) removeFolder(folder); });
