import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const store = require('../../server-utils/collectionStore');

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-colstore-'));
  file = path.join(dir, 'collections.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const col = (name: string) => ({ id: `id-${name}`, name, modelIds: [] });
const names = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8')).map((c: any) => c.name);

describe('collectionStore.resolveFile', () => {
  it('uses COLLECTIONS_FILE, absolute or relative to the working directory', () => {
    expect(store.resolveFile({ COLLECTIONS_FILE: '/x/c.json' }, '/app')).toBe('/x/c.json');
    expect(store.resolveFile({ COLLECTIONS_FILE: 'd/c.json' }, '/app')).toBe(path.join('/app', 'd/c.json'));
  });
  it('defaults to data/collections.json, and a separate file under test', () => {
    expect(store.resolveFile({}, '/app')).toBe(path.join('/app', 'data', 'collections.json'));
    expect(store.resolveFile({ COLLECTIONS_FILE: '  ' }, '/app')).toBe(path.join('/app', 'data', 'collections.json'));
    expect(store.resolveFile({ NODE_ENV: 'test' }, '/app')).toBe(path.join('/app', 'data', 'collections.test.json'));
  });
});

describe('reading', () => {
  it('a missing file is an empty list, and reading creates nothing', () => {
    expect(store.read(file)).toEqual([]);
    expect(store.load(file)).toEqual({ ok: true, collections: [] });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('reads a list, and the older { collections: [...] } shape', () => {
    fs.writeFileSync(file, JSON.stringify([col('a')]));
    expect(store.read(file)).toEqual([col('a')]);
    fs.writeFileSync(file, JSON.stringify({ collections: [col('b')] }));
    expect(store.read(file)).toEqual([col('b')]);
  });

  it.each([
    ['broken JSON', '[{"id":'],
    ['a non-list', '{"name":"x"}'],
    ['non-object entries', '[1, null]'],
  ])('%s is an explicit error naming the file and its backup', (_l, content) => {
    fs.writeFileSync(file, content);
    expect(() => store.read(file)).toThrow(store.CollectionsUnreadable);
    expect(() => store.read(file)).toThrow(/collections\.json\.bak/);
    const result = store.load(file);
    expect(result.ok).toBe(false);
    expect(result.error).toBeInstanceOf(store.CollectionsUnreadable);
  });

  it('an unreadable path (a directory) is an error, not an empty list', () => {
    fs.mkdirSync(file);
    expect(store.load(file).ok).toBe(false);
  });
});

describe('writing', () => {
  it('creates the file (and its directory) when there is none, with no backup', () => {
    const nested = path.join(dir, 'a', 'b', 'collections.json');
    store.write(nested, [col('one')]);
    expect(names(nested)).toEqual(['one']);
    expect(fs.readdirSync(path.dirname(nested))).toEqual(['collections.json']);
  });

  it('keeps each previous version: newest in .bak, then .bak.1 ... up to the limit', () => {
    for (let i = 1; i <= 9; i++) store.write(file, [col(`v${i}`)]);
    expect(names(file)).toEqual(['v9']);
    expect(names(`${file}.bak`)).toEqual(['v8']);
    expect(names(`${file}.bak.1`)).toEqual(['v7']);
    expect(names(`${file}.bak.2`)).toEqual(['v6']);
    expect(names(`${file}.bak.${store.BACKUP_COUNT - 1}`)).toEqual([`v${9 - store.BACKUP_COUNT}`]);
    expect(fs.existsSync(`${file}.bak.${store.BACKUP_COUNT}`)).toBe(false);
    expect(store.backupFiles(file)).toHaveLength(store.BACKUP_COUNT);
  });

  it('writing the same content again changes nothing and rotates nothing', () => {
    store.write(file, [col('a')]);
    store.write(file, [col('a')]);
    expect(fs.existsSync(`${file}.bak`)).toBe(false);
  });

  it('never leaves a temporary file behind', () => {
    store.write(file, [col('a')]);
    store.write(file, [col('b')]);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('refuses to write over an unparseable file, leaving it and the good backups alone', () => {
    store.write(file, [col('good1')]);
    store.write(file, [col('good2')]);
    const bakBefore = fs.readFileSync(`${file}.bak`, 'utf8');
    fs.writeFileSync(file, '{ broken');
    expect(() => store.write(file, [col('new')])).toThrow(store.CollectionsUnreadable);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe(bakBefore);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('a failure while writing the new content leaves the old file whole and no partial file', () => {
    store.write(file, [col('one')]);
    const before = fs.readFileSync(file, 'utf8');
    const realWrite = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((target: any, data: any, ...rest: any[]) => {
      if (typeof target === 'number') {
        realWrite(target, String(data).slice(0, 5)); // a partial write, then the disk fails
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return (realWrite as any)(target, data, ...rest);
    }) as any);
    expect(() => store.write(file, [col('two')])).toThrow(/ENOSPC/);
    vi.restoreAllMocks();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.readdirSync(dir).sort()).toEqual(['collections.json']); // no .tmp, no rotation
  });

  it('a failure at the final rename leaves the old file whole and no temporary file', () => {
    store.write(file, [col('one')]);
    const before = fs.readFileSync(file, 'utf8');
    const realRename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation(((from: any, to: any) => {
      if (to === file) throw new Error('rename failed');
      return realRename(from, to);
    }) as any);
    expect(() => store.write(file, [col('two')])).toThrow(/rename failed/);
    vi.restoreAllMocks();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

describe('collectionStore.membership', () => {
  it('maps each model to the collections it is in, and follows changes to the file', () => {
    store.write(file, [
      { id: 'c1', name: 'One', modelIds: ['a', 'b'] },
      { id: 'c2', name: 'Two', modelIds: ['b', '', 7 as any] },
    ]);
    const map = store.membership(file);
    expect([...map.keys()].sort()).toEqual(['a', 'b']);
    expect([...map.get('a')]).toEqual(['c1']);
    expect([...map.get('b')].sort()).toEqual(['c1', 'c2']);
    expect([...store.memberIds(file)].sort()).toEqual(['a', 'b']);

    store.write(file, [{ id: 'c2', name: 'Two', modelIds: ['b'] }]);
    expect([...store.memberIds(file)]).toEqual(['b']);
    expect([...store.membership(file).get('b')]).toEqual(['c2']);
  });
});
