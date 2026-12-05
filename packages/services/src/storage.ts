// Where CVs and other files are kept. On the server: a folder on disk (STORAGE_DIR), backed up with the database.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Storage } from './providers.ts';

const safeKey = (key: string) => {
  if (!/^[A-Za-z0-9/_.-]+$/.test(key) || key.includes('..') || key.startsWith('/')) throw new Error('Bad storage key');
  return key;
};

export class DiskStorage implements Storage {
  constructor(private readonly dir: string) {}
  async put(key: string, data: Buffer): Promise<void> {
    const file = path.join(this.dir, safeKey(key));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  async get(key: string): Promise<Buffer> {
    return readFile(path.join(this.dir, safeKey(key)));
  }
}

export class MemoryStorage implements Storage {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer): Promise<void> {
    this.files.set(safeKey(key), data);
  }
  async get(key: string): Promise<Buffer> {
    const f = this.files.get(key);
    if (!f) throw new Error('File not found');
    return f;
  }
}
