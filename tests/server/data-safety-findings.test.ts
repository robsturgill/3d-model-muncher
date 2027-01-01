import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// Peer-review findings on restore, undo, conversion, collections and pictures.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-safety-'));
const collectionsFile = path.join(scratch, 'collections.json');
const saved = { cols: process.env.COLLECTIONS_FILE, backups: process.env.MUNCHIE_BACKUP_DIR };

let app: any;
let migration: any;
let tmp: { root: string; cleanup: () => void };
let backups: string;
let run = 0;
// As root a folder's mode does not stop anyone
const asRoot = process.getuid?.() === 0 || process.platform === 'win32';

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
  migration = require('../../server-utils/migration');
});

afterAll(() => {
  for (const [key, value] of [['COLLECTIONS_FILE', saved.cols], ['MUNCHIE_BACKUP_DIR', saved.backups]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  tmp = createTempModelsDir();
  backups = path.join(scratch, `backups-${++run}`);
  process.env.MUNCHIE_BACKUP_DIR = backups;
  setServerModelDir(tmp.root);
  for (const name of fs.readdirSync(scratch)) {
    if (name.startsWith('collections.json')) fs.rmSync(path.join(scratch, name), { force: true });
  }
  fs.writeFileSync(collectionsFile, '[]');
});

afterEach(() => {
  vi.restoreAllMocks();
  tmp.cleanup();
});

const at = (rel: string) => path.join(tmp.root, rel);
const sidecarRel = (rel: string) => rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json');
const sidecarPath = (rel: string) => at(sidecarRel(rel));
const readSidecar = (rel: string) => JSON.parse(fs.readFileSync(sidecarPath(rel), 'utf8'));
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');
const pngBytes = (tag: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]);
const png = (tag: string) => `data:image/png;base64,${pngBytes(tag).toString('base64')}`;
const mediaName = (tag: string) => `${crypto.createHash('sha256').update(pngBytes(tag)).digest('hex')}.png`;
const hasMedia = (tag: string) => fs.existsSync(path.join(tmp.root, '.munchie_media', mediaName(tag)));

function seed(rel: string, data: Record<string, unknown> = {}, content = `solid ${rel}`) {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), content);
  writeJson(sidecarPath(rel), { id: rel.replace(/\W+/g, '-'), name: rel, tags: [], hash: md5(content), ...data });
}

const rebuild = () => request(app).post('/api/rebuild-index').send({});
const restore = (backupData: unknown, extra: Record<string, unknown> = {}) =>
  request(app).post('/api/restore-munchie-files').send({ backupData, strategy: 'force', ...extra });
const backupOf = (...rels: string[]) => ({
  files: rels.map((rel) => ({ originalPath: sidecarRel(rel), content: readSidecar(rel), hash: readSidecar(rel).hash })),
});
const storedCollections = () => JSON.parse(fs.readFileSync(collectionsFile, 'utf8'));

async function convert() {
  const res = await request(app).post('/api/migration/start').send({ confirm: true });
  for (;;) {
    const status = (await request(app).get('/api/migration/status')).body;
    if (!status.busy) return { res: res.body, status };
    await new Promise((r) => setTimeout(r, 10));
  }
}
const undo = async () => (await request(app).post('/api/migration/rollback').send({ confirm: true })).body;
const runDir = async () => path.join(backups, (await request(app).get('/api/migration/status')).body.snapshots[0].name);
const tmpFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? tmpFiles(path.join(dir, e.name)) : e.name.endsWith('.tmp') ? [e.name] : []);

describe('a restore that cannot write (P2-6)', () => {
  it('says it failed and leaves no partial file', async () => {
    seed('a.stl', { notes: 'kept' });
    const backup = backupOf('a.stl');
    fs.unlinkSync(sidecarPath('a.stl'));
    fs.mkdirSync(sidecarPath('a.stl')); // nothing can be written over a folder

    const res = await restore(backup);

    expect(res.body.success).toBe(false);
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.error).toContain('1 errors');
    expect(tmpFiles(tmp.root)).toEqual([]);
  });
});

describe('a backup with a malformed entry (P2-7)', () => {
  it.each([[null], ['text'], [{}]])('is refused before anything changes: %j', async (bad) => {
    const collections = [{ id: 'c1', name: 'Keep me', modelIds: [] }];
    fs.writeFileSync(collectionsFile, JSON.stringify(collections));

    const res = await restore({ files: [bad], collections: [] }, { collectionsStrategy: 'replace' });

    expect(res.status).toBe(400);
    expect(storedCollections()).toEqual(collections);
  });
});

describe('a backup that left damaged files out (P2-16)', () => {
  it('says so when it is restored', async () => {
    seed('a.stl');
    const res = await restore({ ...backupOf('a.stl'), unreadable: ['broken-munchie.json'] });
    expect(res.body.notInBackup).toEqual(['broken-munchie.json']);
    expect(res.body.summary).toContain('1 damaged file(s) were not in the backup');
  });
});

describe('restoring a deleted model that has an identical copy (P2-8)', () => {
  async function backupThenDelete(copyData: Record<string, unknown>) {
    seed('original.stl', { id: 'original', notes: 'old notes' }, 'same');
    const backup = backupOf('original.stl');
    fs.unlinkSync(at('original.stl'));
    fs.unlinkSync(sidecarPath('original.stl'));
    seed('copy.stl', { id: 'copy', ...copyData }, 'same');
    await rebuild();
    return backup;
  }

  it('does not write over what the copy holds', async () => {
    const backup = await backupThenDelete({ notes: 'notes of the copy' });

    const res = await restore(backup, { strategy: 'hash-match' });

    expect(readSidecar('copy.stl')).toMatchObject({ id: 'copy', notes: 'notes of the copy' });
    expect(res.body.skipped).toHaveLength(1);
  });

  it('still follows a moved model that holds nothing of its own', async () => {
    const backup = await backupThenDelete({});
    await restore(backup, { strategy: 'hash-match' });
    expect(readSidecar('copy.stl')).toMatchObject({ id: 'original', notes: 'old notes' });
  });
});

describe('undo with an unusable saved copy (P2-9, P2-10)', () => {
  beforeEach(async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    seed('b.stl', { parsedImages: [png('b')] });
    await convert();
  });

  it.each([
    ['damaged', (file: string) => { fs.unlinkSync(file); fs.writeFileSync(file, '{"id":'); }],
    ['missing', (file: string) => fs.unlinkSync(file)],
  ])('leaves the file alone and finishes when the copy is %s', async (_what, spoil) => {
    spoil(path.join(await runDir(), 'files', sidecarRel('a.stl')));
    const before = fs.readFileSync(sidecarPath('a.stl'), 'utf8');

    const result = await undo();

    expect(result).toMatchObject({ success: true, restored: 1, errors: [], unusable: [sidecarRel('a.stl')] });
    expect(fs.readFileSync(sidecarPath('a.stl'), 'utf8')).toBe(before);
    expect(readSidecar('b.stl').parsedImages).toEqual([png('b')]);
    // Neither a second undo nor a new conversion is left stuck
    expect((await convert()).res.success).toBe(true);
  });
});

describe('a damaged run record (P2-11)', () => {
  beforeEach(async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    seed('b.stl', { parsedImages: [png('b')] });
    await convert();
  });

  it('reports converted files the journal no longer lists', async () => {
    const journal = path.join(await runDir(), 'journal.ndjson');
    const [first] = fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean);
    fs.writeFileSync(journal, first);

    const result = await undo();

    expect(result.restored).toBe(1);
    expect(result.untracked).toBe(1);
    expect(result.success).toBe(false);
  });

  it('names a run whose manifest cannot be read', async () => {
    const dir = await runDir();
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"state":');
    const status = (await request(app).get('/api/migration/status')).body;
    expect(status.unreadableRuns).toEqual([path.basename(dir)]);
  });
});

describe.skipIf(asRoot)('folders the server may not use (P2-13)', () => {
  const locked: string[] = [];
  const lock = (rel: string, mode: number) => { fs.chmodSync(at(rel), mode); locked.push(at(rel)); };
  afterEach(() => { for (const dir of locked.splice(0)) fs.chmodSync(dir, 0o755); });

  it('converts the rest and reports the folder that cannot be written', async () => {
    seed('locked/a.stl', { parsedImages: [png('a')] });
    seed('open/b.stl', { parsedImages: [png('b')] });
    lock('locked', 0o555);

    const { status } = await convert();

    expect(status.job).toMatchObject({ state: 'complete', migrated: 1 });
    expect(status.job.errors.map((e: any) => e.path)).toContain(sidecarRel('locked/a.stl'));
    expect(readSidecar('open/b.stl').imageVersion).toBe(2);
  });

  it('still checks and converts when a folder cannot be read', async () => {
    seed('secret/a.stl', { parsedImages: [png('a')] });
    seed('open/b.stl', { parsedImages: [png('b')] });
    lock('secret', 0o000);

    const dry = await request(app).get('/api/migration/dry-run');
    expect(dry.status).toBe(200);
    expect(dry.body.report.broken.map((b: any) => b.path)).toContain('secret');
    expect((await convert()).status.job).toMatchObject({ state: 'complete', migrated: 1 });
  });
});

describe('a picture name without imageVersion (P2-20)', () => {
  it('is picked up by the conversion', async () => {
    fs.mkdirSync(at('.munchie_media'), { recursive: true });
    fs.writeFileSync(at(`.munchie_media/${mediaName('a')}`), pngBytes('a'));
    seed('a.stl', { parsedImages: [mediaName('a')] });

    expect((await request(app).get('/api/migration/dry-run')).body.report.toMigrate).toBe(1);
    await convert();

    expect(readSidecar('a.stl')).toMatchObject({ imageVersion: 2, parsedImages: [mediaName('a')] });
    await undo();
    expect(readSidecar('a.stl').imageVersion).toBeUndefined();
  });
});

describe('a missing collections.json (P2-14)', () => {
  it('is not read as empty while earlier versions are there', async () => {
    fs.writeFileSync(`${collectionsFile}.bak`, JSON.stringify([{ id: 'c1', name: 'Mine', modelIds: [] }]));
    fs.unlinkSync(collectionsFile);

    const read = await request(app).get('/api/collections');
    const write = await request(app).post('/api/collections').send({ name: 'New', modelIds: [] });

    expect(read.body.success).toBe(false);
    expect(write.body.success).toBe(false);
    expect(fs.existsSync(collectionsFile)).toBe(false);
    expect(fs.readFileSync(`${collectionsFile}.bak`, 'utf8')).toContain('Mine');
  });
});

describe('collection backups when saving keeps failing (P2-15)', () => {
  it('keeps the history', async () => {
    const store = require('../../server-utils/collectionStore');
    for (const name of ['one', 'two', 'three']) store.write(collectionsFile, [{ id: name, name, modelIds: [] }]);
    const rename = fs.renameSync;
    vi.spyOn(require('fs'), 'renameSync').mockImplementation(((from: string, to: string) => {
      if (to === collectionsFile) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return rename(from, to);
    }) as typeof fs.renameSync);

    for (let i = 0; i < 6; i++) {
      expect(() => store.write(collectionsFile, [{ id: 'four', name: 'four', modelIds: [] }])).toThrow('busy');
    }

    expect(fs.readFileSync(`${collectionsFile}.bak.2`, 'utf8')).toContain('"one"');
  });
});

describe('scanning (P2-17)', () => {
  it('never writes a new sidecar in place', async () => {
    fs.writeFileSync(at('new.stl'), 'solid new');
    const write = vi.spyOn(require('fs'), 'writeFileSync');

    await request(app).post('/api/scan-models').send({ fileType: 'stl' });

    expect(readSidecar('new.stl').name).toBeTruthy();
    expect(write.mock.calls.map(([file]) => file)).not.toContain(sidecarPath('new.stl'));
  });
});

describe('pictures shared with a model the deleting walk could miss (P2-18)', () => {
  const remove = () =>
    request(app).delete('/api/models/delete').send({ modelIds: ['a-stl'], fileTypes: ['stl', 'json'] });

  beforeEach(async () => {
    seed('a.stl', { userDefined: { images: [png('shared')] } });
    await request(app).post('/api/save-model').send({ filePath: sidecarRel('a.stl'), notes: 'x' });
  });

  const shareWith = (rel: string) => seed(rel, { imageVersion: 2, parsedImages: [mediaName('shared')] });

  it('keeps one used under lost+found', async () => {
    shareWith('lost+found/b.stl');
    await rebuild();
    await remove();
    expect(hasMedia('shared')).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('keeps one used behind a symlinked folder', async () => {
    const elsewhere = fs.mkdtempSync(path.join(scratch, 'linked-'));
    writeJson(path.join(elsewhere, 'b-stl-munchie.json'), { id: 'b', parsedImages: [mediaName('shared')] });
    fs.symlinkSync(elsewhere, at('linked'), 'dir');
    await rebuild();
    await remove();
    fs.unlinkSync(at('linked'));
    expect(hasMedia('shared')).toBe(true);
  });
});

describe('pictures that kept copies refer to (P2-22, P2-24)', () => {
  it('stay through a replace restore while collections.json.bak names them', async () => {
    fs.mkdirSync(at('.munchie_media'), { recursive: true });
    fs.writeFileSync(at(`.munchie_media/${mediaName('cover')}`), pngBytes('cover'));
    fs.writeFileSync(collectionsFile, JSON.stringify([{ id: 'c1', name: 'C', modelIds: [], images: [mediaName('cover')] }]));

    await restore({ files: [], collections: [] }, { collectionsStrategy: 'replace' });

    expect(hasMedia('cover')).toBe(true);
  });

  it('stay while the copy an undo kept names them', async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    await convert();
    await request(app).post('/api/save-model').send({ filePath: sidecarRel('a.stl'), userDefined: { images: [png('late')] } });
    await undo();
    // Using the same picture again, and dropping it, makes it a candidate
    for (const images of [[png('late')], [png('other')], []]) {
      await request(app).post('/api/save-model').send({ filePath: sidecarRel('a.stl'), userDefined: { images } });
    }

    expect(hasMedia('other')).toBe(false);
    expect(hasMedia('late')).toBe(true);
  });
});

// Undo keeps its copies as hard links where it can, so anything that writes a
// sidecar in place would change the copy with it
describe('writers replace sidecars and never write into them (P3-3)', () => {
  it.each([
    ['saving', () => request(app).post('/api/save-model').send({ filePath: sidecarRel('a.stl'), notes: 'edited' })],
    ['regenerating', () => request(app).post('/api/regenerate-munchie-files').send({ filePaths: ['a.stl'] })],
    ['restoring', () => restore({ files: [{ originalPath: sidecarRel('a.stl'), content: { id: 'a-stl', name: 'other' } }] })],
  ])('%s after a conversion leaves the saved copy as it was', async (_what, write) => {
    seed('a.stl', { parsedImages: [png('a')], notes: 'original' });
    const original = fs.readFileSync(sidecarPath('a.stl'), 'utf8');
    await convert();
    const copy = path.join(await runDir(), 'files', sidecarRel('a.stl'));
    // An untouched sidecar shares its file with the snapshot: link it again
    fs.unlinkSync(sidecarPath('a.stl'));
    fs.linkSync(copy, sidecarPath('a.stl'));

    await write();

    expect(fs.readFileSync(sidecarPath('a.stl'), 'utf8')).not.toBe(original);
    expect(fs.readFileSync(copy, 'utf8')).toBe(original);
  });

  it('restore only writes metadata files, not other files in the library', async () => {
    seed('a.stl');
    const res = await restore({ files: [{ originalPath: 'a.stl', content: { id: 'x' } }] });
    expect(res.body.skipped).toHaveLength(1);
    expect(fs.readFileSync(at('a.stl'), 'utf8')).toBe('solid a.stl');
  });
});
