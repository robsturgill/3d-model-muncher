import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// server.js reads COLLECTIONS_FILE once at load. Use a private file so this
// suite cannot race with collections.test.ts over data/collections.test.json.
const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-'));
const collectionsFile = path.join(collectionsDir, 'collections.json');
const previousCollectionsFile = process.env.COLLECTIONS_FILE;

let app: any;
let tmp: { root: string; cleanup: () => void };

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
});

afterAll(() => {
  if (previousCollectionsFile === undefined) delete process.env.COLLECTIONS_FILE;
  else process.env.COLLECTIONS_FILE = previousCollectionsFile;
});

beforeEach(() => {
  tmp = createTempModelsDir();
  setServerModelDir(tmp.root);
  fs.writeFileSync(collectionsFile, '[]');
});

afterEach(() => tmp.cleanup());

/** Write a model file and its sidecar. `rel` is the model path inside the library. */
function seed(rel: string, sidecar: Record<string, unknown>) {
  const model = path.join(tmp.root, rel);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(model, `solid ${rel}`);
  writeJson(sidecarPath(rel), { name: path.basename(rel), tags: [], ...sidecar });
}

function sidecarPath(rel: string) {
  return path.join(tmp.root, rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json'));
}

const readSidecar = (rel: string) => JSON.parse(fs.readFileSync(sidecarPath(rel), 'utf8'));
const readCollections = () => JSON.parse(fs.readFileSync(collectionsFile, 'utf8'));
const reindex = () => request(app).post('/api/rebuild-index').send({});
const list = async (query = 'pageSize=0') => (await request(app).get(`/api/models?${query}`)).body as any[];
const ids = async (query?: string) => (await list(query)).map(m => m.id).sort();

describe('GET /api/models and hidden models', () => {
  beforeEach(async () => {
    seed('a.stl', { id: 'a' });
    seed('b.stl', { id: 'b', hidden: true });
    seed('c.stl', { id: 'c', hidden: true });
    await reindex();
  });

  it('returns hidden models to the request the UI makes, so the client can show them', async () => {
    expect(await ids('pageSize=0')).toEqual(['a', 'b', 'c']);
  });

  it('leaves hidden models out only when asked to', async () => {
    expect(await ids('pageSize=0&showHidden=false')).toEqual(['a']);
    expect(await ids('pageSize=0&showHidden=true')).toEqual(['a', 'b', 'c']);
  });

  it('fetches specific models by id, hidden or not', async () => {
    expect(await ids('pageSize=0&ids=b&ids=a')).toEqual(['a', 'b']);
    expect(await ids('pageSize=0&ids=c')).toEqual(['c']);
    expect(await ids('pageSize=0&ids=nope')).toEqual([]);
  });
});

describe('deleting a model', () => {
  let collectionId: string;

  beforeEach(async () => {
    seed('a.stl', { id: 'a' });
    seed('b.stl', { id: 'b' });
    seed('c.stl', { id: 'c' });
    await reindex();
    const res = await request(app).post('/api/collections').send({
      name: 'Set',
      modelIds: ['a', 'b', 'c'],
      coverModelId: 'a',
      groups: [{ name: 'G', modelIds: ['a', 'b'] }],
    });
    collectionId = res.body.collection.id;
    await request(app).post('/api/collections').send({ name: 'Other', modelIds: ['c'] });
  });

  function expectAPruned() {
    const [set, other] = readCollections();
    expect(set.id).toBe(collectionId);
    expect(set.modelIds).toEqual(['b', 'c']);
    expect(set.groups[0].modelIds).toEqual(['b']);
    expect(set.coverModelId).toBeUndefined();
    expect(other.modelIds).toEqual(['c']);
  }

  it('metadata-only delete removes it from the list and from collections', async () => {
    const res = await request(app).delete('/api/models/delete').send({ modelIds: ['a'], fileTypes: ['json'] });
    expect(res.body.success).toBe(true);
    expect(await ids()).toEqual(['b', 'c']);
    expectAPruned();
    expect((await request(app).get('/api/load-model?id=a')).status).toBe(404);
    // no junk sidecar for a model that is gone
    const save = await request(app).post('/api/save-model').send({ id: 'a', notes: 'x' });
    expect(save.status).toBe(404);
    expect(fs.existsSync(sidecarPath('a.stl'))).toBe(false);
  });

  it('POST /api/delete-models removes it from the list and from collections', async () => {
    const res = await request(app).post('/api/delete-models').send({ files: ['a.stl', 'a-stl-munchie.json'] });
    expect(res.body.success).toBe(true);
    expect(await ids()).toEqual(['b', 'c']);
    expectAPruned();
  });

  it('leaves collections alone when the file to delete does not belong to a model', async () => {
    fs.writeFileSync(path.join(tmp.root, 'notes.txt'), 'x');
    const before = fs.readFileSync(collectionsFile, 'utf8');
    await request(app).post('/api/delete-models').send({ files: ['notes.txt'] });
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(before);
    expect(await ids()).toEqual(['a', 'b', 'c']);
  });

  it('deletes an upper-case .STL model file', async () => {
    seed('Wedge.STL', { id: 'wedge' });
    await reindex();
    await request(app).delete('/api/models/delete').send({ modelIds: ['wedge'], fileTypes: ['json', 'stl'] });
    expect(fs.existsSync(path.join(tmp.root, 'Wedge.STL'))).toBe(false);
  });
});

describe('sidecars that share an id', () => {
  const FIRST = 'uploads/part.stl';
  const SECOND = 'folderA/part.stl';

  beforeEach(async () => {
    seed(FIRST, { id: 'part', notes: 'first', created: '2026-01-01T00:00:00.000Z' });
    seed(SECOND, { id: 'part', notes: 'second', created: '2026-02-01T00:00:00.000Z' });
    await reindex();
  });

  async function byPath() {
    return Object.fromEntries((await list()).map(m => [m.filePath.replace(/\\/g, '/'), m.id as string]));
  }

  it('lists both, the older one keeping the id, without rewriting either file', async () => {
    const before = fs.readFileSync(sidecarPath(SECOND), 'utf8');
    const listed = await byPath();
    expect(Object.keys(listed).sort()).toEqual([SECOND, FIRST]);
    expect(listed[FIRST]).toBe('part');
    expect(listed[SECOND]).toMatch(/^part~[0-9a-f]{8}$/);
    await reindex();
    expect(await byPath()).toEqual(listed);
    expect(fs.readFileSync(sidecarPath(SECOND), 'utf8')).toBe(before);
  });

  it('loads and saves each one by its own id', async () => {
    const second = (await byPath())[SECOND];
    const loaded = await request(app).get('/api/load-model').query({ id: second });
    expect(loaded.body.notes).toBe('second');
    expect(loaded.body.id).toBe(second);

    const saved = await request(app).post('/api/save-model').send({ id: second, notes: 'edited' });
    expect(saved.body.refreshedModel.id).toBe(second);
    expect(readSidecar(SECOND).notes).toBe('edited');
    expect(readSidecar(FIRST).notes).toBe('first');
    expect((await byPath())[SECOND]).toBe(second);
  });

  it('returns the listed id when a sidecar is loaded by path', async () => {
    const second = (await byPath())[SECOND];
    const res = await request(app).get('/api/load-model').query({ filePath: 'folderA/part-stl-munchie.json' });
    expect(res.body.id).toBe(second);
  });

  it('deletes only the one asked for', async () => {
    const second = (await byPath())[SECOND];
    await request(app).delete('/api/models/delete').send({ modelIds: [second], fileTypes: ['json', 'stl'] });
    expect(fs.existsSync(path.join(tmp.root, SECOND))).toBe(false);
    expect(fs.existsSync(path.join(tmp.root, FIRST))).toBe(true);
    expect(await ids()).toEqual(['part']);
  });

  it('deletes both in one request', async () => {
    const listed = await byPath();
    const res = await request(app).delete('/api/models/delete')
      .send({ modelIds: [listed[FIRST], listed[SECOND]], fileTypes: ['json', 'stl'] });
    expect(res.body.errors).toEqual([]);
    expect(await ids()).toEqual([]);
  });

  it('keeps a collection member its id after the other one is deleted', async () => {
    const second = (await byPath())[SECOND];
    await request(app).post('/api/collections').send({ name: 'Set', modelIds: [second] });
    expect(readSidecar(SECOND).id).toBe(second);

    await request(app).delete('/api/models/delete').send({ modelIds: ['part'], fileTypes: ['json', 'stl'] });
    expect(await ids()).toEqual([second]);
    expect(readCollections()[0].modelIds).toEqual([second]);
    expect((await list())[0].inCollection).toBe(true);
  });

  it('keeps both ids when regenerating by path', async () => {
    const before = await byPath();
    const res = await request(app).post('/api/regenerate-munchie-files').send({ filePaths: [SECOND] });
    expect(res.body.processed).toBe(1);
    expect(await byPath()).toEqual(before);
  });

  it('regenerates the right file by id', async () => {
    const second = (await byPath())[SECOND];
    const before = fs.readFileSync(sidecarPath(FIRST), 'utf8');
    const res = await request(app).post('/api/regenerate-munchie-files').send({ modelIds: [second] });
    expect(res.body.processed).toBe(1);
    expect(readSidecar(SECOND).id).toBe(second);
    expect(fs.readFileSync(sidecarPath(FIRST), 'utf8')).toBe(before);
  });
});

describe('uploading the same file name into two folders', () => {
  it('lists both under distinct ids written to their sidecars', async () => {
    for (const folder of ['folderA', 'folderB']) {
      const res = await request(app).post('/api/upload-models')
        .field('destinations', JSON.stringify([folder]))
        .attach('files', Buffer.from('solid part\nendsolid part\n'), 'part.stl');
      expect(res.body.success).toBe(true);
    }
    const listed = await ids();
    expect(listed).toHaveLength(2);
    expect(readSidecar('folderA/part.stl').id).toBe('part');
    expect(readSidecar('folderB/part.stl').id).toMatch(/^part~[0-9a-f]{8}$/);
    expect(listed).toEqual([readSidecar('folderA/part.stl').id, readSidecar('folderB/part.stl').id].sort());
  });

  it('handles two same-named files in one batch', async () => {
    const res = await request(app).post('/api/upload-models')
      .field('destinations', JSON.stringify(['folderA', 'folderB']))
      .attach('files', Buffer.from('solid one\nendsolid one\n'), 'part.stl')
      .attach('files', Buffer.from('solid two\nendsolid two\n'), 'part.stl');
    expect(res.body.success).toBe(true);
    expect(new Set(await ids()).size).toBe(2);
  });
});

describe('collections with members the index has not seen', () => {
  beforeEach(async () => {
    seed('a.stl', { id: 'a' });
    await reindex();
    // added outside the app, after the index was built
    seed('late.stl', { id: 'late' });
  });

  const isMember = async (id: string) => (await list()).find(m => m.id === id)?.inCollection;

  it('finds them when a collection is created', async () => {
    const res = await request(app).post('/api/collections').send({ name: 'Set', modelIds: ['late'] });
    expect(res.body.unresolvedModelIds).toBeUndefined();
    expect(await isMember('late')).toBe(true);
  });

  it('finds them when they are added to a collection', async () => {
    const created = await request(app).post('/api/collections').send({ name: 'Set', modelIds: [] });
    seed('later.stl', { id: 'later' });
    await request(app).post('/api/collections')
      .send({ id: created.body.collection.id, name: 'Set', modelIds: ['later'] });
    expect(await isMember('later')).toBe(true);
  });

  it('reports ids that match no model instead of dropping them quietly', async () => {
    const res = await request(app).post('/api/collections').send({ name: 'Set', modelIds: ['a', 'ghost'] });
    expect(res.body.success).toBe(true);
    expect(res.body.collection.modelIds).toEqual(['a', 'ghost']);
    expect(res.body.unresolvedModelIds).toEqual(['ghost']);
    expect(await isMember('a')).toBe(true);
  });
});
