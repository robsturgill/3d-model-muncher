import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// server.js reads COLLECTIONS_FILE once at load, so this suite gets its own.
const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-hidden-'));
const collectionsFile = path.join(collectionsDir, 'collections.json');
const previousCollectionsFile = process.env.COLLECTIONS_FILE;
const MARKER = '.munchie-hidden-upgrade.json';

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
  for (const name of fs.readdirSync(collectionsDir)) fs.unlinkSync(path.join(collectionsDir, name));
});

afterEach(() => tmp.cleanup());

const sidecarPath = (id: string) => path.join(tmp.root, `${id}-stl-munchie.json`);
const readSidecar = (id: string) => JSON.parse(fs.readFileSync(sidecarPath(id), 'utf8'));
function seed(id: string, extra: Record<string, unknown> = {}) {
  fs.writeFileSync(path.join(tmp.root, `${id}.stl`), `solid ${id}`);
  writeJson(sidecarPath(id), { id, name: id, tags: [], lastModified: '2026-01-01T00:00:00.000Z', ...extra });
}
const writeCollections = (list: unknown[]) => fs.writeFileSync(collectionsFile, JSON.stringify(list));
const reindex = () => request(app).post('/api/rebuild-index').send({});
const list = async (query = 'pageSize=0') => (await request(app).get(`/api/models?${query}`)).body as any[];
const grid = async () => (await list('pageSize=0&showHidden=false')).map(m => m.id).sort();
const save = (body: any) => request(app).post('/api/collections').send(body);
const remove = (id: string) => request(app).delete(`/api/collections/${id}`);
const hide = (id: string, hidden = true) => request(app).post('/api/save-model').send({ id, hidden });

describe('hidden by hand versus in a collection', () => {
  beforeEach(async () => {
    seed('a');
    seed('b');
    seed('c');
    await reindex();
  });

  it('keeps a model the user hid through every collection change', async () => {
    await hide('c');
    const { body } = await save({ name: 'Set', modelIds: ['a'] });
    await save({ id: body.collection.id, name: 'Set', modelIds: ['a', 'b'] });
    expect(readSidecar('c').hidden).toBe(true);
    await save({ name: 'Other', modelIds: ['b'] });
    await remove(body.collection.id);
    expect(readSidecar('c').hidden).toBe(true);
    expect(await grid()).toEqual(['a']);
  });

  it('keeps it hidden after it has been in a collection and left again', async () => {
    await hide('a');
    const { body } = await save({ name: 'Set', modelIds: ['a'] });
    await save({ id: body.collection.id, name: 'Set', modelIds: [] });
    expect(readSidecar('a').hidden).toBe(true);
    expect(await grid()).toEqual(['b', 'c']);
  });

  it('takes members out of the grid without touching their sidecars', async () => {
    const before = ['a', 'b'].map(id => fs.readFileSync(sidecarPath(id), 'utf8'));
    const { body } = await save({ name: 'Set', modelIds: ['a', 'b'] });
    expect(await grid()).toEqual(['c']);
    const all = await list();
    expect(all.filter(m => m.inCollection).map(m => m.id).sort()).toEqual(['a', 'b']);
    expect(all.some(m => m.hidden)).toBe(false);
    expect((await list(`pageSize=0&collectionId=${body.collection.id}`)).map(m => m.id).sort()).toEqual(['a', 'b']);
    expect((await request(app).get('/api/models/meta')).body.hiddenCount).toBe(2);

    await remove(body.collection.id);
    expect(await grid()).toEqual(['a', 'b', 'c']);
    expect(['a', 'b'].map(id => fs.readFileSync(sidecarPath(id), 'utf8'))).toEqual(before);
  });

  it('does not store the list-only inCollection flag', async () => {
    await request(app).post('/api/save-model').send({ id: 'a', notes: 'x', inCollection: true });
    expect(readSidecar('a')).not.toHaveProperty('inCollection');
  });
});

describe('upgrading a library in which collections wrote hidden=true', () => {
  beforeEach(async () => {
    seed('member', { hidden: true });
    seed('manual', { hidden: true });
    seed('plain');
    writeCollections([{ id: 'col-1', name: 'Set', modelIds: ['member', 'plain'] }]);
    await reindex();
  });

  it('clears the flag on members only, and nothing becomes visible', async () => {
    expect(await grid()).toEqual([]);
    expect(readSidecar('member')).toMatchObject({ hidden: false, lastModified: '2026-01-01T00:00:00.000Z' });
    expect(readSidecar('manual').hidden).toBe(true);
    const marker = JSON.parse(fs.readFileSync(path.join(tmp.root, MARKER), 'utf8'));
    expect(marker.cleared).toEqual([{ path: 'member-stl-munchie.json', id: 'member' }]);
    expect(marker.pending).toEqual([]);
  });

  it('runs before the first collection change, so removing a member shows it as before', async () => {
    await save({ id: 'col-1', name: 'Set', modelIds: ['plain'] });
    expect(await grid()).toEqual(['member']);
  });

  it('runs once: a member hidden by hand afterwards stays hidden', async () => {
    await list();
    await hide('member');
    // as after a restart, or with another library in between
    const other = createTempModelsDir();
    setServerModelDir(other.root);
    await list();
    setServerModelDir(tmp.root);
    await list();
    expect(readSidecar('member').hidden).toBe(true);
    other.cleanup();
  });

  it('waits while collections.json is damaged', async () => {
    fs.writeFileSync(collectionsFile, '[{');
    await list();
    expect(fs.existsSync(path.join(tmp.root, MARKER))).toBe(false);
    expect(readSidecar('member').hidden).toBe(true);
    writeCollections([{ id: 'col-1', name: 'Set', modelIds: ['member'] }]);
    await list();
    expect(readSidecar('member').hidden).toBe(false);
  });
});

describe('restoring a backup', () => {
  const restore = (backupData: any) =>
    request(app).post('/api/restore-munchie-files').send({ backupData, strategy: 'force', collectionsStrategy: 'replace' });
  const takeBackup = async () => {
    const res = await request(app).post('/api/backup-munchie-files').send({})
      .buffer(true).parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    return JSON.parse(zlib.gunzipSync(res.body).toString('utf8'));
  };
  const file = (id: string, extra: Record<string, unknown>) =>
    ({ originalPath: `${id}-stl-munchie.json`, content: { id, name: id, tags: [], ...extra } });

  it('from before this change clears the flag on restored members only', async () => {
    seed('member');
    seed('manual');
    await reindex();
    const res = await restore({
      version: '1.1.0',
      files: [file('member', { hidden: true }), file('manual', { hidden: true })],
      collections: [{ id: 'col-1', name: 'Set', modelIds: ['member'] }],
    });
    expect(res.body.success).toBe(true);
    expect(readSidecar('member').hidden).toBe(false);
    expect(readSidecar('manual').hidden).toBe(true);
    expect(await grid()).toEqual([]);
  });

  it('made by this version keeps members that were hidden by hand', async () => {
    seed('a');
    await reindex();
    await save({ name: 'Set', modelIds: ['a'] });
    await hide('a');
    const backup = await takeBackup();
    expect(backup.hiddenIsManual).toBe(true);

    // into an empty library, which has never been upgraded
    tmp.cleanup();
    tmp = createTempModelsDir();
    setServerModelDir(tmp.root);
    fs.writeFileSync(path.join(tmp.root, 'a.stl'), 'solid a');
    await restore(backup);
    await list();
    expect(readSidecar('a').hidden).toBe(true);
  });
});
