import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// Peer-review findings on deleting, undo, ids, listing, locking and collections.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-review-'));
const collectionsFile = path.join(scratch, 'collections.json');
const saved = { cols: process.env.COLLECTIONS_FILE, backups: process.env.MUNCHIE_BACKUP_DIR };

let app: any;
let migration: any;
let modelIndex: any;
let tmp: { root: string; cleanup: () => void };

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  process.env.MUNCHIE_BACKUP_DIR = path.join(scratch, 'backups');
  app = require('../../server');
  migration = require('../../server-utils/migration');
  modelIndex = require('../../server-utils/modelIndex');
});

afterAll(() => {
  modelIndex.configureCache(null);
  for (const [key, value] of [['COLLECTIONS_FILE', saved.cols], ['MUNCHIE_BACKUP_DIR', saved.backups]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  tmp = createTempModelsDir();
  setServerModelDir(tmp.root);
  fs.writeFileSync(collectionsFile, '[]');
});

afterEach(() => tmp.cleanup());

const at = (rel: string) => path.join(tmp.root, rel);
const sidecarRel = (rel: string) => rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json');
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');

function seed(rel: string, data: Record<string, unknown> = {}, content = `solid ${rel}`) {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), content);
  writeJson(at(sidecarRel(rel)), { id: rel.replace(/\W+/g, '-'), name: rel, tags: [], hash: md5(content), ...data });
}

function move(rel: string, to: string) {
  fs.mkdirSync(path.dirname(at(to)), { recursive: true });
  fs.renameSync(at(rel), at(to));
  fs.renameSync(at(sidecarRel(rel)), at(sidecarRel(to)));
}

const rebuild = () => request(app).post('/api/rebuild-index').send({});
const list = async () => (await request(app).get('/api/models?pageSize=0')).body as any[];
const collect = (modelIds: string[], extra: Record<string, unknown> = {}) =>
  request(app).post('/api/collections').send({ name: 'c', modelIds, ...extra });
const members = async () => (await request(app).get('/api/collections')).body.collections[0].modelIds;
const remove = (modelIds: string[], fileTypes = ['3mf', 'stl', 'json']) =>
  request(app).delete('/api/models/delete').send({ modelIds, fileTypes });

describe('deleting a model that changed outside the app', () => {
  it('finds a moved model and deletes its files', async () => {
    seed('Toys/benchy.3mf', { id: 'benchy' });
    await rebuild();
    await collect(['benchy']);
    move('Toys/benchy.3mf', 'Moved/benchy.3mf');

    const res = await remove(['benchy']);

    expect(res.body).toMatchObject({ success: true, errors: [] });
    expect(res.body.deleted).toHaveLength(2);
    expect(fs.existsSync(at('Moved/benchy.3mf'))).toBe(false);
    expect(fs.existsSync(at('Moved/benchy-munchie.json'))).toBe(false);
    expect(await members()).toEqual([]);
  });

  it('reports a model it cannot find and leaves its collections alone', async () => {
    seed('a.3mf', { id: 'a' });
    await rebuild();
    await collect(['a']);
    fs.unlinkSync(at('a.3mf'));
    fs.unlinkSync(at('a-munchie.json'));

    const res = await remove(['a']);

    expect(res.body.success).toBe(false);
    expect(res.body.errors).toEqual([expect.objectContaining({ modelId: 'a' })]);
    expect(await members()).toEqual(['a']);
  });

  it('reports when there was nothing of the requested type to delete', async () => {
    seed('a.3mf', { id: 'a' });
    await rebuild();
    await collect(['a']);

    const res = await remove(['a'], ['stl']);

    expect(res.body.success).toBe(false);
    expect(res.body.errors).toEqual([expect.objectContaining({ modelId: 'a', error: expect.stringMatching(/nothing/i) })]);
    expect(await members()).toEqual(['a']);
  });
});

describe('undoing a conversion', () => {
  it('asks for confirmation, so a bare cross-site POST changes nothing', async () => {
    const res = await request(app).post('/api/migration/rollback').set('Content-Type', 'text/plain').send('');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/confirm/);
  });
});

describe('a copied model folder', () => {
  const copy = () => {
    fs.mkdirSync(at('a'), { recursive: true });
    for (const name of ['benchy.3mf', 'benchy-munchie.json']) fs.copyFileSync(at(`Toys/Boats/${name}`), at(`a/${name}`));
  };
  const listedAt = async (id: string) => (await list()).find((m) => m.id === id)?.filePath.replace(/\\/g, '/');

  beforeEach(async () => {
    seed('Toys/Boats/benchy.3mf', { id: 'benchy', created: '2024-01-01T00:00:00.000Z' });
    await rebuild();
  });

  it('does not take the id over on Refresh', async () => {
    copy();
    await request(app).post('/api/scan-models').send({ stream: false });
    expect(await listedAt('benchy')).toBe('Toys/Boats/benchy.3mf');
  });

  it('does not take the id over on a rebuild', async () => {
    copy();
    await rebuild();
    expect(await listedAt('benchy')).toBe('Toys/Boats/benchy.3mf');
  });

  it('does not take the id over when the server restarts with its cache', async () => {
    const cache = path.join(scratch, 'index-cache.json');
    modelIndex.configureCache(cache);
    modelIndex.loadIndex(tmp.root);
    await modelIndex.saveCache();
    copy();
    modelIndex.loadIndex(tmp.root);
    modelIndex.configureCache(null);
    expect(await listedAt('benchy')).toBe('Toys/Boats/benchy.3mf');
  });
});

describe('models in folders starting with a dot', () => {
  it('stay listed, as earlier versions listed them', async () => {
    seed('.archive/old.stl', { id: 'old' });
    seed('.munchie_media/not-a-model.stl', { id: 'media' });
    await rebuild();
    expect((await list()).map((m) => m.id)).toEqual(['old']);
  });
});

describe('while a restore or undo is writing', () => {
  it.each([
    ['scanning', () => request(app).post('/api/scan-models').send({ stream: false })],
    ['regenerating', () => request(app).post('/api/regenerate-munchie-files').send({ filePaths: ['a.stl'] })],
    ['uploading', () => request(app).post('/api/upload-models').attach('files', Buffer.from('solid b'), 'b.stl')],
    ['deleting by id', () => remove(['a-stl'])],
    ['deleting by file', () => request(app).post('/api/delete-models').send({ files: ['a.stl'] })],
  ])('refuses %s', async (_what, send) => {
    seed('a.stl');
    await rebuild();
    const release = migration.acquire('restore');
    try {
      const res = await send();
      expect(res.status).toBe(409);
      expect(fs.existsSync(at('a.stl'))).toBe(true);
      expect(fs.existsSync(at('uploads/b.stl'))).toBe(false);
    } finally {
      release();
    }
  });
});

describe('a stored collection over the current limits', () => {
  const old = {
    id: 'c1', name: 'Old', description: 'd'.repeat(6000), category: '', tags: ['  '], images: [],
    modelIds: ['gone'], groups: [],
  };
  beforeEach(() => fs.writeFileSync(collectionsFile, JSON.stringify([old])));
  const update = (changes: Record<string, unknown>) => request(app).post('/api/collections').send({ ...old, ...changes });

  it('can still have its members changed', async () => {
    const res = await update({ modelIds: [] });
    expect(res.status).toBe(200);
    expect(await members()).toEqual([]);
  });

  it('is still checked where a field changes', async () => {
    const res = await update({ description: 'e'.repeat(6000) });
    expect(res.status).toBe(400);
  });
});
