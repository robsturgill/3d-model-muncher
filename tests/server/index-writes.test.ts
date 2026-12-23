import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// server.js reads COLLECTIONS_FILE once at load: use a private one
const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-'));
const collectionsFile = path.join(collectionsDir, 'collections.json');
const previousCollectionsFile = process.env.COLLECTIONS_FILE;

let app: any;
let modelIndex: any;
let tmp: { root: string; cleanup: () => void };

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
  modelIndex = require('../../server-utils/modelIndex');
});

afterAll(() => {
  if (previousCollectionsFile === undefined) delete process.env.COLLECTIONS_FILE;
  else process.env.COLLECTIONS_FILE = previousCollectionsFile;
});

const rels = ['a.stl', 'b.stl', 'c.stl', 'sub/d.stl', 'sub/e.stl'];
let fullBuilds: ReturnType<typeof vi.spyOn>[];

beforeEach(async () => {
  tmp = createTempModelsDir();
  setServerModelDir(tmp.root);
  fs.writeFileSync(collectionsFile, '[]');
  for (const rel of rels) seed(rel);
  await request(app).post('/api/rebuild-index').send({});
  fullBuilds = [vi.spyOn(modelIndex, 'buildIndex'), vi.spyOn(modelIndex, 'rebuild'), vi.spyOn(modelIndex, 'loadIndex')];
});

afterEach(() => {
  vi.restoreAllMocks();
  tmp.cleanup();
});

const sidecar = (rel: string) => path.join(tmp.root, rel.replace(/\.stl$/i, '-stl-munchie.json'));
const read = (rel: string) => JSON.parse(fs.readFileSync(sidecar(rel), 'utf8'));
const stlBytes = (name: string) => `solid ${name}\nendsolid ${name}\n`;

function seed(rel: string, data: Record<string, unknown> = {}) {
  const model = path.join(tmp.root, rel);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(model, stlBytes(rel));
  writeJson(sidecar(rel), { id: rel, name: path.basename(rel), tags: [], ...data });
}

const list = async () => (await request(app).get('/api/models?pageSize=0')).body as any[];
const listed = async () => (await list()).map(m => m.id).sort();

/** No write rescanned the library, and the index is what a rescan would give. */
async function expectIncrementalAndCorrect() {
  for (const spy of fullBuilds) expect(spy).not.toHaveBeenCalled();
  const incremental = await list();
  await request(app).post('/api/rebuild-index').send({});
  expect(await list()).toEqual(incremental);
}

const createCollection = (modelIds: string[], extra: Record<string, unknown> = {}) =>
  request(app).post('/api/collections').send({ name: 'set', modelIds, ...extra });

describe('writes keep the index up to date without a rescan', () => {
  it('upload', async () => {
    const res = await request(app).post('/api/upload-models')
      .attach('files', Buffer.from(stlBytes('new')), 'new.stl');
    expect(res.body.processed).toEqual(['uploads/new-stl-munchie.json']);
    expect(await listed()).toContain('new');
    await expectIncrementalAndCorrect();
  });

  it('collection create, update and delete', async () => {
    const created = (await createCollection(['a.stl', 'b.stl'])).body.collection;
    expect(read('a.stl').hidden).toBe(true);

    await createCollection(['b.stl', 'c.stl'], { id: created.id });
    expect([read('a.stl').hidden, read('b.stl').hidden, read('c.stl').hidden]).toEqual([false, true, true]);

    await request(app).delete(`/api/collections/${created.id}`);
    expect((await list()).filter(m => m.hidden)).toEqual([]);
    expect([read('b.stl').hidden, read('c.stl').hidden]).toEqual([false, false]);
    await expectIncrementalAndCorrect();
  });

  it('scan finds models added, changed and removed outside the app', async () => {
    fs.writeFileSync(path.join(tmp.root, 'dropped.stl'), stlBytes('dropped'));
    seed('copied.stl', { id: 'copied' });
    seed('a.stl', { notes: 'edited elsewhere' });
    fs.unlinkSync(path.join(tmp.root, 'b.stl'));

    const res = await request(app).post('/api/scan-models').send({ fileType: 'stl' });
    expect(res.body.success).toBe(true);
    const models = await list();
    expect(models.map(m => m.name)).toContain('copied.stl');
    expect(models).toHaveLength(6);
    expect(models.find(m => m.id === 'a.stl').notes).toBe('edited elsewhere');
    await expectIncrementalAndCorrect();
  });

  it('streamed scan is indexed before it reports done', async () => {
    seed('copied.stl', { id: 'copied' });
    const res = await request(app).post('/api/scan-models').send({ fileType: 'stl', stream: true });
    expect(res.text.trim().split('\n').map(line => JSON.parse(line).type)).toContain('done');
    expect(await listed()).toContain('copied');
    await expectIncrementalAndCorrect();
  });

  it('regenerate', async () => {
    seed('a.stl', { notes: 'kept', hash: 'stale' });
    const res = await request(app).post('/api/regenerate-munchie-files')
      .send({ modelIds: ['a.stl'], filePaths: ['b.stl'] });
    expect(res.body.processed).toBe(2);
    expect((await list()).find(m => m.id === 'a.stl').hash).not.toBe('stale');
    await expectIncrementalAndCorrect();
  });

  it('delete by id and by file', async () => {
    await request(app).delete('/api/models/delete').send({ modelIds: ['a.stl'], fileTypes: ['stl', 'json'] });
    await request(app).post('/api/delete-models').send({ files: ['b.stl'] });
    expect(await listed()).toEqual(['c.stl', 'sub/d.stl', 'sub/e.stl']);
    await expectIncrementalAndCorrect();
  });

  it('restore', async () => {
    const res = await request(app).post('/api/restore-munchie-files').send({
      strategy: 'path-match',
      backupData: {
        files: [{ originalPath: 'a-stl-munchie.json', content: { id: 'a.stl', name: 'from backup', tags: [] } }],
      },
    });
    expect(res.body.restored).toHaveLength(1);
    expect((await list()).find(m => m.id === 'a.stl').name).toBe('from backup');
    await expectIncrementalAndCorrect();
  });
});

/** Names of the sidecars read while `action` runs. */
async function sidecarsReadBy(action: () => Promise<unknown>) {
  const reads: string[] = [];
  const original = fs.readFileSync;
  const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: any, ...args: any[]) => {
    if (String(file).endsWith('-munchie.json')) reads.push(path.basename(String(file)));
    return (original as any)(file, ...args);
  }) as any);
  await action();
  spy.mockRestore();
  return [...new Set(reads)];
}

describe('saving a model', () => {
  it('reads no other sidecar when no picture was dropped', async () => {
    await request(app).post('/api/save-model').send({ id: 'a.stl', notes: 'one' });
    // The second save replaces a timestamp, which looks like a media file name
    const reads = await sidecarsReadBy(() => request(app).post('/api/save-model').send({ id: 'a.stl', notes: 'two' }));
    expect(reads).toEqual(['a-stl-munchie.json']);
  });
});

describe('collection writes', () => {
  it('reads only the sidecars of the models it changes', async () => {
    const reads = await sidecarsReadBy(async () => {
      const created = (await createCollection(['a.stl'])).body.collection;
      await request(app).delete(`/api/collections/${created.id}`);
    });

    expect(reads).toEqual(['a-stl-munchie.json']);
  });

  it('finds a member added outside the app since the index was built', async () => {
    seed('late.stl', { id: 'late' });
    const res = await createCollection(['late']);
    expect(res.body.unresolvedModelIds).toBeUndefined();
    expect(read('late.stl').hidden).toBe(true);
    await expectIncrementalAndCorrect();
  });

  it('are applied one after another, so none leaves members hidden behind', async () => {
    for (let i = 0; i < 150; i++) seed(`many/${i}.stl`, { id: `m${i}` });
    await request(app).post('/api/rebuild-index').send({});
    const ids = Array.from({ length: 150 }, (_, i) => `m${i}`);
    const { collection } = (await createCollection(['a.stl'])).body;

    const server = app.listen(0);
    try {
      await Promise.all([
        request(server).post('/api/collections').send({ id: collection.id, name: 'set', modelIds: ids }),
        request(server).delete(`/api/collections/${collection.id}`),
      ]);
    } finally {
      server.close();
    }
    const members = new Set(JSON.parse(fs.readFileSync(collectionsFile, 'utf8')).flatMap((c: any) => c.modelIds));
    expect((await list()).filter(m => m.hidden && !members.has(m.id))).toEqual([]);
  });
});
