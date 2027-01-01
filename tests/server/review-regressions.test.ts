import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// Regressions for the defects found by the final verification pass.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-v1-'));
const collectionsFile = path.join(scratch, 'collections.json');
const saved = { cols: process.env.COLLECTIONS_FILE, backups: process.env.MUNCHIE_BACKUP_DIR };

let app: any;
let migration: any;
let modelIndex: any;
let tmp: { root: string; cleanup: () => void };
let backups: string;
let run = 0;

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
  migration = require('../../server-utils/migration');
  modelIndex = require('../../server-utils/modelIndex');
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

afterEach(() => tmp.cleanup());

const png = (tag: string) =>
  `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]).toString('base64')}`;
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');
const sidecarPath = (rel: string) =>
  path.join(tmp.root, rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json'));
const readSidecar = (rel: string) => JSON.parse(fs.readFileSync(sidecarPath(rel), 'utf8'));
const media = () => {
  const dir = path.join(tmp.root, '.munchie_media');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};

function seed(rel: string, data: Record<string, unknown> = {}, content = `solid ${rel}`) {
  fs.writeFileSync(path.join(tmp.root, rel), content);
  writeJson(sidecarPath(rel), { id: rel.replace(/\W+/g, '-'), name: rel, tags: [], hash: md5(content), ...data });
}

const rebuild = () => request(app).post('/api/rebuild-index').send({});
const restore = (backupData: unknown, extra: Record<string, unknown> = {}) =>
  request(app).post('/api/restore-munchie-files').send({ backupData, strategy: 'force', ...extra });

async function convert() {
  const res = await request(app).post('/api/migration/start').send({ confirm: true });
  expect(res.body.started).toBe(true);
  for (;;) {
    const status = await request(app).get('/api/migration/status');
    if (status.body.job?.state !== 'running') return;
    await new Promise((r) => setTimeout(r, 10));
  }
}
const undo = () => request(app).post('/api/migration/rollback').send({ confirm: true });

describe('restoring collections an earlier version accepted', () => {
  const legacy = [
    {
      id: 'c1', name: 'n'.repeat(600), description: 'd'.repeat(6000), modelIds: [],
      tags: ['t'.repeat(150), '  ', ''], images: [''],
    },
    { id: 'c1', name: 'Same id', modelIds: [] },
  ];

  it('restores them, and the sidecars, keeping a repeated id with a warning', async () => {
    seed('a.stl', { notes: 'damaged' });
    await rebuild();
    const res = await restore({
      files: [{ originalPath: 'a-stl-munchie.json', content: { id: 'a-stl', name: 'a', tags: [], notes: 'backed up' } }],
      collections: legacy,
    });
    expect(res.status).toBe(200);
    expect(readSidecar('a.stl').notes).toBe('backed up');
    const stored = JSON.parse(fs.readFileSync(collectionsFile, 'utf8'));
    expect(stored.map((c: any) => c.id)).toEqual(['c1', 'c1']);
    expect(stored[0].description).toHaveLength(6000);
    expect(stored[0].tags).toEqual(['t'.repeat(150)]);
    expect(res.body.collections.warnings).toEqual([{ code: 'duplicate_collection_id', id: 'c1', count: 2 }]);
  });

  it('adds nothing when the same backup is merged over itself', async () => {
    expect((await restore({ files: [], collections: legacy })).status).toBe(200);
    const first = fs.readFileSync(collectionsFile, 'utf8');
    expect((await restore({ files: [], collections: legacy })).status).toBe(200);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(first);
  });
});

it('keeps the original when two backup entries restore to the same file', async () => {
  seed('a.stl', { name: 'original' });
  await rebuild();
  const entry = (name: string) => ({ originalPath: 'a-stl-munchie.json', content: { id: 'a-stl', name, tags: [] } });
  const res = await restore({ files: [entry('first'), entry('second')] });
  expect(res.body.restored).toHaveLength(1);
  expect(res.body.skipped[0].reason).toMatch(/same file/);
  const kept = path.join(backups, res.body.previousVersions, 'files', 'a-stl-munchie.json');
  expect(JSON.parse(fs.readFileSync(kept, 'utf8')).name).toBe('original');
});

describe('/api/model-thumbnail', () => {
  it.each(['text/html', 'image/svg+xml'])('never serves an inline %s document', async (type) => {
    seed('a.stl', { parsedImages: [`data:${type};base64,${Buffer.from('<script>1</script>').toString('base64')}`] });
    await rebuild();
    expect((await request(app).get('/api/model-thumbnail/a-stl')).status).toBe(404);
  });

  it('serves an inline raster picture without content sniffing', async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    await rebuild();
    const res = await request(app).get('/api/model-thumbnail/a-stl');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

it('searches a library in which a name and a category are numbers', async () => {
  seed('a.stl', { name: 5, category: 7 });
  seed('b.stl');
  await rebuild();
  const res = await request(app).get('/api/models?pageSize=10&search=b&sortBy=modelName_asc');
  expect(res.status).toBe(200);
  expect(res.body.models.map((m: any) => m.id)).toEqual(['b-stl']);
  expect((await request(app).get('/api/models?pageSize=10&category=7')).body.total).toBe(1);
});

describe('undoing a conversion', () => {
  it('leaves a different model that now has the same name alone', async () => {
    seed('a.stl', { notes: 'old model', parsedImages: [png('old')] });
    await rebuild();
    await convert();
    seed('a.stl', { notes: 'new model', imageVersion: 2 }, 'solid another');
    const before = fs.readFileSync(sidecarPath('a.stl'), 'utf8');
    const res = await undo();
    expect(res.body).toMatchObject({ restored: 0, replaced: ['a-stl-munchie.json'] });
    expect(fs.readFileSync(sidecarPath('a.stl'), 'utf8')).toBe(before);
  });

  it('can be run again for files that were not there', async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    await rebuild();
    const original = fs.readFileSync(sidecarPath('a.stl'), 'utf8');
    await convert();
    fs.renameSync(sidecarPath('a.stl'), path.join(scratch, 'away.json'));
    expect((await undo()).body).toMatchObject({ restored: 0, missing: ['a-stl-munchie.json'] });
    fs.renameSync(path.join(scratch, 'away.json'), sidecarPath('a.stl'));
    expect((await undo()).body).toMatchObject({ restored: 1 });
    expect(fs.readFileSync(sidecarPath('a.stl'), 'utf8')).toBe(original);
  });
});

describe('undoing when a converted model is gone for good', () => {
  it('moves on to the older conversion instead of offering the same one forever', async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    await rebuild();
    const original = fs.readFileSync(sidecarPath('a.stl'), 'utf8');
    await convert();
    seed('b.stl', { parsedImages: [png('b')] });
    await rebuild();
    await convert();
    fs.unlinkSync(sidecarPath('b.stl'));
    expect((await undo()).body).toMatchObject({ missing: ['b-stl-munchie.json'] });
    expect((await undo()).body).toMatchObject({ restored: 1 });
    expect(fs.readFileSync(sidecarPath('a.stl'), 'utf8')).toBe(original);
    const status = await request(app).get('/api/migration/status');
    expect(status.body.snapshots.filter((s: any) => s.canUndo)).toEqual([]);
  });
});

it('loads a sidecar whose name contains two dots, but not one outside the library', async () => {
  seed('Vase..final.stl');
  await rebuild();
  const load = (filePath: string) => request(app).get('/api/load-model').query({ filePath });
  expect((await load('Vase..final-stl-munchie.json')).status).toBe(200);
  expect((await load('../Vase..final-stl-munchie.json')).status).toBe(400);
  expect((await load('a\\..\\..\\x.json')).status).toBe(400);
});

it('keeps using the cache where the volume ignores letter case', async () => {
  seed('u.stl');
  fs.renameSync(path.join(tmp.root, 'u.stl'), path.join(tmp.root, 'u.STL'));
  const realExists = fs.existsSync;
  const spy = vi.spyOn(require('fs'), 'existsSync').mockImplementation((p: any) =>
    realExists(p) || realExists(String(p).replace(/\.stl$/, '.STL')));
  try {
    modelIndex.buildIndex(tmp.root);
    expect((await modelIndex.sync(tmp.root)).read).toBe(0);
  } finally {
    spy.mockRestore();
  }
});

describe('while a restore or an undo is rewriting the library', () => {
  it.each(['restore', 'undoing the image conversion'])('refuses saves and keeps pictures (%s)', async (name) => {
    seed('a.stl', { parsedImages: [png('a')] });
    await rebuild();
    await request(app).post('/api/save-model').send({ filePath: 'a-stl-munchie.json', notes: 'x' });
    const pictures = media();
    expect(pictures).toHaveLength(1);
    const release = migration.acquire(name);
    try {
      const save = await request(app).post('/api/save-model').send({ filePath: 'a-stl-munchie.json', notes: 'y' });
      expect(save.status).toBe(409);
      expect(readSidecar('a.stl').notes).toBe('x');
      await request(app).delete('/api/models/delete').send({ modelIds: ['a-stl'] });
      expect(media()).toEqual(pictures);
    } finally {
      release();
    }
  });
});

it('notices a .stl renamed to .STL while the server was down', async () => {
  const cache = path.join(scratch, 'index-cache.json');
  seed('c.stl');
  try {
    modelIndex.configureCache(cache);
    modelIndex.buildIndex(tmp.root);
    await modelIndex.saveCache();
    fs.renameSync(path.join(tmp.root, 'c.stl'), path.join(tmp.root, 'c.STL'));
    modelIndex.loadIndex(tmp.root);
    expect(modelIndex.getAll().map((m: any) => m.modelUrl)).toEqual([expect.stringMatching(/c\.STL$/)]);
  } finally {
    modelIndex.configureCache(null);
  }
});
