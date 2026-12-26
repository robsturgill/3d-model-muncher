import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-mig-'));
const collectionsFile = path.join(scratch, 'collections.json');
const saved = { cols: process.env.COLLECTIONS_FILE, backups: process.env.MUNCHIE_BACKUP_DIR };

let app: any;
let migration: any;
let tmp: { root: string; cleanup: () => void };
let backups: string;
let run = 0;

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
  fs.writeFileSync(collectionsFile, '[]');
});

afterEach(() => {
  Object.assign(migration.hooks, { freeBytes: null, link: null, beforeVerify: null, afterWrite: null });
  tmp.cleanup();
});

// --- helpers ---------------------------------------------------------------

const pngBytes = (tag: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]);
const png = (tag: string) => `data:image/png;base64,${pngBytes(tag).toString('base64')}`;
const mediaName = (tag: string) => `${crypto.createHash('sha256').update(pngBytes(tag)).digest('hex')}.png`;
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');

const sidecarRel = (rel: string) => rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json');
const sidecarPath = (rel: string, root = tmp.root) => path.join(root, sidecarRel(rel));
const readSidecar = (rel: string, root = tmp.root) => JSON.parse(fs.readFileSync(sidecarPath(rel, root), 'utf8'));
const mediaDir = (root = tmp.root) => path.join(root, '.munchie_media');
const media = (root = tmp.root) => (fs.existsSync(mediaDir(root)) ? fs.readdirSync(mediaDir(root)).sort() : []);

/** A v1 model. Identical `content` makes duplicates. */
function seed(rel: string, sidecar: Record<string, unknown> = {}, content = `solid ${rel}`) {
  const model = path.join(tmp.root, rel);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(model, content);
  writeJson(sidecarPath(rel), {
    id: rel.replace(/\W+/g, '-'), name: path.basename(rel), tags: ['t'], notes: `notes of ${rel}`,
    hash: md5(content), ...sidecar,
  });
}

/** Two duplicates, a same-named pair, one without images. */
function seedLibrary() {
  seed('a.stl', { parsedImages: [png('a')], userDefined: { images: [{ id: 'u', data: png('user-a') }], thumbnail: 'user:0' } }, 'same');
  seed('copy/a.stl', { parsedImages: [png('a')] }, 'same');
  seed('b.3mf', { parsedImages: [png('b1'), png('b2')] });
  seed('plain.stl', { parsedImages: [] });
  writeJson(collectionsFile, [{ id: 'c1', name: 'C', modelIds: ['b-3mf'] }]);
}

/** Every file under a directory, with its bytes. */
function snapshotTree(dir: string, base = dir, out: Record<string, string> = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) snapshotTree(full, base, out);
    else out[path.relative(base, full)] = fs.readFileSync(full).toString('base64');
  }
  return out;
}
const sidecars = () =>
  Object.fromEntries(Object.entries(snapshotTree(tmp.root)).filter(([name]) => name.endsWith('-munchie.json')));

const dryRun = async () => (await request(app).get('/api/migration/dry-run')).body.report;
const status = async () => (await request(app).get('/api/migration/status')).body;
const rollback = () => request(app).post('/api/migration/rollback').send({ confirm: true });

async function finished() {
  for (let i = 0; i < 2000; i++) {
    const s = await status();
    if (!s.busy) return s;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('migration did not finish');
}

async function migrate() {
  const res = await request(app).post('/api/migration/start').send({ confirm: true });
  return { res, status: await finished() };
}

const runDirs = () => (fs.existsSync(backups) ? fs.readdirSync(backups).filter((n) => n.startsWith('pre-migrate-')) : []);

// --- dry run ----------------------------------------------------------------

describe('dry run', () => {
  it('reports the library without changing anything', async () => {
    seedLibrary();
    const before = snapshotTree(tmp.root);

    const report = await dryRun();

    expect(report).toMatchObject({ total: 4, toMigrate: 3, imagesToMove: 5, alreadyMigrated: 0, noImages: 1, brokenCount: 0 });
    expect(report.duplicateGroups.count).toBe(1);
    expect(report.duplicateGroups.examples[0].paths.sort()).toEqual(['a-stl-munchie.json', 'copy/a-stl-munchie.json']);
    expect(report.sameNameGroups.count).toBe(1);
    expect(report.space.mediaBytes).toBe(['a', 'user-a', 'b1', 'b2'].reduce((n, t) => n + pngBytes(t).length, 0));
    expect(report.space.ok).toBe(true);
    expect(snapshotTree(tmp.root)).toEqual(before);
    expect(runDirs()).toEqual([]);
  });

  it('does not count models without images as already migrated (B10)', async () => {
    seedLibrary();
    await migrate();
    expect(await dryRun()).toMatchObject({ toMigrate: 0, alreadyMigrated: 3, noImages: 1 });
  });
});

// --- migration --------------------------------------------------------------

describe('migration', () => {
  it('will not start without confirmation, and the one-click endpoint is gone', async () => {
    seedLibrary();
    const before = snapshotTree(tmp.root);
    expect((await request(app).post('/api/migration/start').send({})).status).toBe(400);
    expect((await request(app).post('/api/migrate-images')).status).toBe(404);
    expect(snapshotTree(tmp.root)).toEqual(before);
  });

  it('snapshots, converts, verifies and keeps every other field', async () => {
    seedLibrary();
    const original = sidecars();

    const { res, status: after } = await migrate();

    expect(res.status).toBe(202);
    expect(after.job).toMatchObject({ state: 'complete', migrated: 3, errorCount: 0, total: 4, done: 4 });
    const a = readSidecar('a.stl');
    expect(a).toMatchObject({ imageVersion: 2, notes: 'notes of a.stl', tags: ['t'] });
    expect(a.parsedImages).toEqual([mediaName('a')]);
    expect(a.userDefined).toEqual({ images: [{ id: 'u', file: mediaName('user-a') }], thumbnail: 'user:0' });
    expect(fs.readFileSync(path.join(mediaDir(), mediaName('user-a')))).toEqual(pngBytes('user-a'));
    expect(media()).toEqual(['a', 'user-a', 'b1', 'b2'].map(mediaName).sort());

    const [dir] = runDirs();
    const kept = snapshotTree(path.join(backups, dir, 'files'));
    expect(kept).toEqual(original);
    expect(fs.existsSync(path.join(backups, dir, 'collections.json'))).toBe(true);
    expect(after.snapshots[0]).toMatchObject({ state: 'complete', converted: 3, canUndo: true, interrupted: false });

    // The index serves the new files without a rebuild
    const list = (await request(app).get('/api/models?pageSize=0')).body;
    expect(list.find((m: any) => m.id === 'b-3mf').thumbnailUrl).toBe(`/api/media/${mediaName('b1')}`);
  });

  it('does nothing and takes no snapshot when run again', async () => {
    seedLibrary();
    await migrate();
    const after = snapshotTree(tmp.root);

    const { res } = await migrate();

    expect(res.body.started).toBe(false);
    expect(snapshotTree(tmp.root)).toEqual(after);
    expect(runDirs()).toHaveLength(1);
  });

  it('resumes a run that was killed part way, keeping the original snapshot', async () => {
    seedLibrary();
    const original = sidecars();
    migration.hooks.afterWrite = (n: number) => { if (n === 1) throw new Error('killed'); };

    const first = await migrate();
    expect(first.status.job).toMatchObject({ state: 'failed', message: 'killed' });
    expect(first.status.snapshots[0]).toMatchObject({ state: 'failed', converted: 1, interrupted: true });
    expect(Object.entries(sidecars()).filter(([k, v]) => original[k] !== v)).toHaveLength(1);
    // A kill can also leave half a journal line behind
    const [dir] = runDirs();
    fs.appendFileSync(path.join(backups, dir, 'journal.ndjson'), '\n{"p":"b-mu');

    migration.hooks.afterWrite = null;
    const second = await migrate();

    expect(second.status.job).toMatchObject({ state: 'complete', migrated: 2 });
    expect(runDirs()).toEqual([dir]);
    expect(second.status.snapshots[0]).toMatchObject({ state: 'complete', converted: 3 });
    expect(snapshotTree(path.join(backups, dir, 'files'))).toEqual(original);

    expect((await rollback()).body).toMatchObject({ success: true, restored: 3 });
    expect(sidecars()).toEqual(original);
  });

  it('skips damaged sidecars, leaves them alone and reports them (B9)', async () => {
    seedLibrary();
    seed('cut.stl');
    fs.writeFileSync(sidecarPath('cut.stl'), '{"id":"cut","parsedImages":["data:image');
    seed('empty.stl');
    fs.writeFileSync(sidecarPath('empty.stl'), '');
    seed('garbled.stl', { parsedImages: ['data:image/png;base64,!!notbase64', png('good')] });

    const report = await dryRun();
    expect(report.brokenCount).toBe(2);
    expect(report.broken.map((b: any) => b.path).sort()).toEqual(['cut-stl-munchie.json', 'empty-stl-munchie.json']);
    expect(report.badImageCount).toBe(1);

    const broken = ['cut.stl', 'empty.stl'].map((rel) => fs.readFileSync(sidecarPath(rel)));
    const { status: after } = await migrate();

    expect(after.job.state).toBe('complete');
    expect(after.job.errors.map((e: any) => e.path).sort())
      .toEqual(['cut-stl-munchie.json', 'empty-stl-munchie.json', 'garbled-stl-munchie.json']);
    expect(['cut.stl', 'empty.stl'].map((rel) => fs.readFileSync(sidecarPath(rel)))).toEqual(broken);
    // The damaged picture stays where it was; no file is made from it
    expect(readSidecar('garbled.stl').parsedImages).toEqual(['data:image/png;base64,!!notbase64', mediaName('good')]);

    const errors = (await request(app).get('/api/model-errors')).body.errors;
    expect(errors.map((e: any) => e.path).sort()).toEqual(['cut-stl-munchie.json', 'empty-stl-munchie.json']);
    expect(errors[0].error).toBeTruthy();
  });

  it('keeps a sidecar unchanged when a written picture does not read back', async () => {
    seedLibrary();
    const bad = mediaName('b2');
    migration.hooks.beforeVerify = (file: string) => { if (file.endsWith(bad)) fs.writeFileSync(file, 'flipped'); };
    const before = fs.readFileSync(sidecarPath('b.3mf'));

    const first = await migrate();

    expect(first.status.job.errors.map((e: any) => e.path)).toEqual(['b-munchie.json']);
    expect(fs.readFileSync(sidecarPath('b.3mf'))).toEqual(before);
    expect(media()).not.toContain(bad);
    migration.hooks.beforeVerify = null;
    await migrate();
    expect(readSidecar('b.3mf').parsedImages).toEqual([mediaName('b1'), bad]);
    expect(fs.readFileSync(path.join(mediaDir(), bad))).toEqual(pngBytes('b2'));
  });

  it('changes no sidecar when the media folder cannot be written', async () => {
    seedLibrary();
    fs.writeFileSync(mediaDir(), 'a file where the folder should be');
    const before = sidecars();

    const { status: after } = await migrate();

    expect(after.job).toMatchObject({ migrated: 0, errorCount: 3 });
    expect(sidecars()).toEqual(before);
  });

  it('repairs a damaged picture file that is in the way, keeping a copy', async () => {
    seedLibrary();
    fs.mkdirSync(mediaDir(), { recursive: true });
    fs.writeFileSync(path.join(mediaDir(), mediaName('b1')), 'garbage');

    const { status: after } = await migrate();

    expect(after.job).toMatchObject({ state: 'complete', errorCount: 0 });
    expect(fs.readFileSync(path.join(mediaDir(), mediaName('b1')))).toEqual(pngBytes('b1'));
    expect(fs.readFileSync(path.join(backups, runDirs()[0], 'damaged-media', mediaName('b1')), 'utf8')).toBe('garbage');
  });

  it('refuses to start without enough space and changes nothing', async () => {
    seedLibrary();
    const before = snapshotTree(tmp.root);
    migration.hooks.freeBytes = () => 1024;

    expect((await dryRun()).space.ok).toBe(false);
    const { res } = await migrate();

    expect(res.status).toBe(507);
    expect(res.body.error).toMatch(/Not enough free space/);
    expect(snapshotTree(tmp.root)).toEqual(before);
    expect(runDirs()).toEqual([]);
  });

  it('copies the snapshot where hard links are not possible', async () => {
    seedLibrary();
    const original = sidecars();
    migration.hooks.link = () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); };

    const { status: after } = await migrate();

    expect(after.job.state).toBe('complete');
    expect(snapshotTree(path.join(backups, runDirs()[0], 'files'))).toEqual(original);
  });

  it('counts the snapshot copy up front where links do not work', async () => {
    seedLibrary();
    const before = snapshotTree(tmp.root);
    migration.hooks.link = () => { throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); };
    // Room for the pictures alone, not for the pictures and a copy
    migration.hooks.freeBytes = () => 20 * 1024 * 1024;

    const report = await dryRun();
    expect(report.space).toMatchObject({ snapshotIsCopy: true, ok: false });
    expect((await migrate()).res.status).toBe(507);
    expect(snapshotTree(tmp.root)).toEqual(before);
    expect(runDirs()).toEqual([]);
  });

  it('stops before converting anything if the copied snapshot does not fit', async () => {
    seedLibrary();
    const before = snapshotTree(tmp.root);
    let links = 0;
    migration.hooks.link = (source: string, target: string) => {
      // Linking works when checked, then stops, and the volume is full
      if (links++ === 0) return fs.linkSync(source, target);
      migration.hooks.freeBytes = () => 0;
      throw Object.assign(new Error('no links here'), { code: 'EPERM' });
    };

    const { status: after } = await migrate();

    expect(after.job.state).toBe('failed');
    expect(after.job.message).toMatch(/Not enough free space for the snapshot/);
    expect(snapshotTree(tmp.root)).toEqual(before);
  });

  it('allows only one file-rewriting operation at a time', async () => {
    seedLibrary();
    const release = migration.acquire('restore');
    try {
      expect((await request(app).post('/api/migration/start').send({ confirm: true })).status).toBe(409);
      expect((await rollback()).status).toBe(409);
      expect((await request(app).post('/api/backup-munchie-files')).status).toBe(409);
    } finally {
      release();
    }
  });

  it('keeps serving requests while it runs', async () => {
    for (let i = 0; i < 400; i++) seed(`m/${i}.stl`, { parsedImages: [png(`p${i}`)] });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    try {
      const started = await migration.start({ modelsRoot: tmp.root, backupRoot: backups, collectionsFile });
      const before = ticks;
      await started.finished;
      expect(ticks).toBeGreaterThan(before);
      expect(started.job).toMatchObject({ state: 'complete', migrated: 400 });
    } finally {
      clearInterval(timer);
    }
  }, 30000);
});

// --- rollback ---------------------------------------------------------------

describe('rollback', () => {
  it('restores byte-identical sidecars in one call', async () => {
    seedLibrary();
    // Formatting that JSON.stringify would not reproduce
    fs.writeFileSync(sidecarPath('b.3mf'), `{"id":"b-3mf",   "name":"B","parsedImages":["${png('b1')}"]}\r\n`);
    const original = sidecars();
    const collections = fs.readFileSync(collectionsFile);
    await migrate();

    const res = await rollback();

    expect(res.body).toMatchObject({ success: true, restored: 3, changedSince: [], errors: [] });
    expect(sidecars()).toEqual(original);
    expect(fs.readFileSync(collectionsFile)).toEqual(collections);
    expect((await status()).snapshots[0]).toMatchObject({ state: 'rolled-back', canUndo: false });
    expect((await rollback()).status).toBe(404);
    const list = (await request(app).get('/api/models?pageSize=0')).body;
    expect(list.every((m: any) => m.imageVersion === 1)).toBe(true);
  });

  it('keeps a copy of anything edited since the conversion', async () => {
    seedLibrary();
    const original = sidecars();
    await migrate();
    await request(app).post('/api/save-model').send({ id: 'b-3mf', notes: 'written later' });

    const res = await rollback();

    expect(res.body.changedSince).toEqual(['b-munchie.json']);
    const kept = JSON.parse(fs.readFileSync(path.join(backups, res.body.keptIn, 'b-munchie.json'), 'utf8'));
    expect(kept.notes).toBe('written later');
    expect(sidecars()).toEqual(original);
  });

  // a folder moved out of the library and linked back is not written through
  it.skipIf(process.platform === 'win32')('does not write through a folder that now leads outside', async () => {
    seedLibrary();
    await migrate();
    const elsewhere = path.join(scratch, `moved-${run}`);
    fs.renameSync(path.join(tmp.root, 'copy'), elsewhere);
    fs.symlinkSync(elsewhere, path.join(tmp.root, 'copy'), 'junction');
    const moved = snapshotTree(elsewhere);
    try {
      const res = await rollback();
      expect(res.body.errors).toEqual([{ path: 'copy/a-stl-munchie.json', error: 'outside the models folder' }]);
      expect(res.body.restored).toBe(2);
      expect(snapshotTree(elsewhere)).toEqual(moved);
    } finally {
      fs.unlinkSync(path.join(tmp.root, 'copy'));
    }
  });

  it('does not bring back a sidecar deleted since', async () => {
    seedLibrary();
    await migrate();
    fs.unlinkSync(sidecarPath('b.3mf'));

    const res = await rollback();

    expect(res.body.missing).toEqual(['b-munchie.json']);
    expect(fs.existsSync(sidecarPath('b.3mf'))).toBe(false);
  });

  it('undoes an interrupted run', async () => {
    seedLibrary();
    const original = sidecars();
    migration.hooks.afterWrite = (n: number) => { if (n === 2) throw new Error('killed'); };
    await migrate();

    expect((await rollback()).body).toMatchObject({ success: true, restored: 2 });
    expect(sidecars()).toEqual(original);
  });
});

// --- backup and restore -----------------------------------------------------

const download = async () => {
  const res = await request(app).post('/api/backup-munchie-files').buffer(true).parse((r: any, done: any) => {
    const chunks: Buffer[] = [];
    r.on('data', (c: Buffer) => chunks.push(c));
    r.on('end', () => done(null, Buffer.concat(chunks)));
  });
  expect(res.status).toBe(200);
  return res.body as Buffer;
};
const parse = (gz: Buffer) => JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
const upload = (gz: Buffer, strategy = 'hash-match', collectionsStrategy = 'replace') =>
  request(app).post('/api/restore-munchie-files/upload')
    .field('strategy', strategy)
    .field('collectionsStrategy', collectionsStrategy)
    .attach('backupFile', gz, 'backup.gz');

/** A second volume holding only the model files. */
function bareVolume() {
  const bare = createTempModelsDir();
  for (const name of Object.keys(snapshotTree(tmp.root))) {
    if (name.startsWith('.munchie_media') || name.endsWith('.json')) continue;
    fs.mkdirSync(path.dirname(path.join(bare.root, name)), { recursive: true });
    fs.copyFileSync(path.join(tmp.root, name), path.join(bare.root, name));
  }
  return bare;
}

describe('backup and restore', () => {
  it.each(['hash-match', 'path-match', 'force'])('round-trips a migrated library onto an empty volume (%s)', async (strategy) => {
    seedLibrary();
    await migrate();
    const library = { sidecars: sidecars(), media: media() };
    const gz = await download();
    expect(parse(gz).media.map((m: any) => m.name).sort()).toEqual(library.media);

    const bare = bareVolume();
    const old = tmp;
    tmp = bare;
    try {
      setServerModelDir(bare.root);
      fs.writeFileSync(collectionsFile, '[]');
      const res = await upload(gz, strategy);

      expect(res.body).toMatchObject({ success: true, errors: [], skipped: [], missingImages: [] });
      expect(res.body.restored).toHaveLength(4);
      expect(media()).toEqual(library.media);
      expect(Object.keys(sidecars()).sort()).toEqual(Object.keys(library.sidecars).sort());
      for (const rel of ['a.stl', 'copy/a.stl', 'b.3mf', 'plain.stl']) {
        expect(readSidecar(rel)).toEqual(readSidecar(rel, old.root));
      }
      expect(JSON.parse(fs.readFileSync(collectionsFile, 'utf8'))).toHaveLength(1);
      for (const model of (await request(app).get('/api/models?pageSize=0')).body) {
        if (model.hasImages) expect((await request(app).get(model.thumbnailUrl)).status).toBe(200);
      }
    } finally {
      tmp = old;
      bare.cleanup();
    }
  });

  it('restores a v1 backup over a migrated library with no mismatches or orphans', async () => {
    seedLibrary();
    const gz = await download();
    const original = Object.fromEntries(['a.stl', 'copy/a.stl', 'b.3mf', 'plain.stl'].map((r) => [r, readSidecar(r)]));
    await migrate();

    const res = await upload(gz);

    expect(res.body.restored).toHaveLength(4);
    for (const [rel, content] of Object.entries(original)) expect(readSidecar(rel)).toEqual(content);
    expect(media()).toEqual([]);
    // Nothing was destroyed
    expect(res.body.unusedPicturesMoved).toBe(4);
    const previous = path.join(backups, res.body.previousVersions);
    expect(fs.readdirSync(path.join(previous, 'media'))).toHaveLength(4);
    expect(JSON.parse(fs.readFileSync(path.join(previous, 'files', 'a-stl-munchie.json'), 'utf8')).imageVersion).toBe(2);
  });

  it('keeps pictures that another model still uses', async () => {
    seed('a.stl', { imageVersion: 2, parsedImages: [] });
    const gz = await download();
    seed('a.stl', { parsedImages: [png('shared')] });
    seed('later.stl', { parsedImages: [png('shared')] });
    await migrate();

    await upload(gz);

    expect(media()).toEqual([mediaName('shared')]);
  });

  it('does not overwrite a different picture that holds an old-style name', async () => {
    seed('a.stl', { imageVersion: 2, parsedImages: ['abc_parsed_0.png'] });
    fs.mkdirSync(mediaDir(), { recursive: true });
    fs.writeFileSync(path.join(mediaDir(), 'abc_parsed_0.png'), pngBytes('backed up'));
    const gz = await download();
    fs.writeFileSync(path.join(mediaDir(), 'abc_parsed_0.png'), pngBytes('newer'));
    seed('z.stl', { imageVersion: 2, parsedImages: ['abc_parsed_0.png'] });

    await upload(gz);

    expect(readSidecar('a.stl').parsedImages).toEqual([mediaName('backed up')]);
    expect(fs.readFileSync(path.join(mediaDir(), 'abc_parsed_0.png'))).toEqual(pngBytes('newer'));
  });

  it('leaves nothing behind when the backup file is cut short', async () => {
    seedLibrary();
    await migrate();
    const whole = zlib.gunzipSync(await download()).toString('utf8');
    const cuts = [
      zlib.gzipSync(whole.slice(0, whole.lastIndexOf('],"collections"'))),
      zlib.gzipSync(whole).subarray(0, 200),
    ];
    const bare = bareVolume();
    const old = tmp;
    tmp = bare;
    try {
      setServerModelDir(bare.root);
      const before = snapshotTree(bare.root);
      for (const gz of cuts) {
        const res = await upload(gz);
        expect(res.status).toBe(400);
        expect(snapshotTree(bare.root)).toEqual(before);
      }
    } finally {
      tmp = old;
      bare.cleanup();
    }
  });

  it('refuses entries that point outside the library', async () => {
    const outside = path.join(scratch, 'escaped-munchie.json');
    const backup = {
      files: [{ originalPath: path.relative(tmp.root, outside), content: { id: 'x' } }],
      media: [{ name: '../escaped.png', data: pngBytes('x').toString('base64') }],
    };

    const res = await request(app).post('/api/restore-munchie-files').send({ backupData: backup, strategy: 'force' });

    expect(res.body.restored).toEqual([]);
    expect(res.body.skipped).toHaveLength(1);
    expect(res.body.errors).toHaveLength(1);
    expect(fs.existsSync(outside)).toBe(false);
    expect(media()).toEqual([]);
  });

  it('still reads a gzipped backup from before pictures were included', async () => {
    seed('a.stl');
    const old = { version: '1.0.0', files: [{ originalPath: 'a-stl-munchie.json', content: { id: 'a', name: 'old' }, hash: null }] };

    const res = await upload(zlib.gzipSync(JSON.stringify(old, null, 2)));

    expect(res.body.restored).toHaveLength(1);
    expect(readSidecar('a.stl').name).toBe('old');
  });
});
