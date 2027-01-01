import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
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

  it('shows a model again when it leaves a collection, unless it was hidden by hand', async () => {
    await hide('b');
    const { body } = await save({ name: 'Set', modelIds: ['a', 'b', 'c'] });
    expect(await grid()).toEqual([]);
    await save({ id: body.collection.id, name: 'Set', modelIds: ['a'] });
    expect(await grid()).toEqual(['c']);
    await save({ id: body.collection.id, name: 'Set', modelIds: [] });
    expect(await grid()).toEqual(['a', 'c']);
  });

  it('does not store the list-only inCollection flag', async () => {
    await request(app).post('/api/save-model').send({ id: 'a', notes: 'x', inCollection: true });
    expect(readSidecar('a')).not.toHaveProperty('inCollection');
  });
});

describe('collection writes never touch sidecars', () => {
  it('leaves every sidecar byte-identical through create, update and delete', async () => {
    for (const id of ['a', 'b', 'c', 'd']) seed(id, id === 'd' ? { hidden: true } : {});
    await reindex();
    const snapshot = () => Object.fromEntries(['a', 'b', 'c', 'd'].map(id => {
      const file = sidecarPath(id);
      return [id, fs.readFileSync(file, 'utf8') + fs.statSync(file).mtimeMs];
    }));
    const before = snapshot();
    const { body } = await save({ name: 'Set', modelIds: ['a', 'd'] });
    expect(snapshot()).toEqual(before);
    await save({ id: body.collection.id, name: 'Set', modelIds: ['b'] });
    expect(snapshot()).toEqual(before);
    await save({ id: body.collection.id, name: 'Set', modelIds: [] });
    expect(snapshot()).toEqual(before);
    await remove(body.collection.id);
    expect(snapshot()).toEqual(before);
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
  const markerFile = () => path.join(tmp.root, MARKER);

  it('changes no sidecar and un-hides nothing', async () => {
    const before = ['member', 'manual', 'plain'].map(id => fs.readFileSync(sidecarPath(id), 'utf8'));
    expect(await grid()).toEqual([]);
    expect(['member', 'manual', 'plain'].map(id => fs.readFileSync(sidecarPath(id), 'utf8'))).toEqual(before);
    expect(readSidecar('member').hidden).toBe(true);
    expect(readSidecar('manual').hidden).toBe(true);
  });

  it('records the members that carry the flag, and only those', async () => {
    await list();
    const marker = JSON.parse(fs.readFileSync(markerFile(), 'utf8'));
    expect(marker.keptHidden).toEqual([{ path: 'member-stl-munchie.json', id: 'member' }]);
  });

  it('keeps a member that may have been hidden by hand hidden after it leaves the collection', async () => {
    await save({ id: 'col-1', name: 'Set', modelIds: ['plain'] });
    expect(await grid()).toEqual([]);
    expect(readSidecar('member').hidden).toBe(true);
    // the user un-hides it themselves
    await hide('member', false);
    expect(await grid()).toEqual(['member']);
  });

  it('is idempotent: a second run changes nothing and does not rewrite the marker', async () => {
    await list();
    const markerBefore = fs.readFileSync(markerFile(), 'utf8');
    const sidecarsBefore = ['member', 'manual', 'plain'].map(id => fs.readFileSync(sidecarPath(id), 'utf8'));
    // after a restart, or with another library in between
    const other = createTempModelsDir();
    setServerModelDir(other.root);
    await list();
    setServerModelDir(tmp.root);
    await list();
    await reindex();
    await list();
    expect(fs.readFileSync(markerFile(), 'utf8')).toBe(markerBefore);
    expect(['member', 'manual', 'plain'].map(id => fs.readFileSync(sidecarPath(id), 'utf8'))).toEqual(sidecarsBefore);
    other.cleanup();
  });

  it('runs once: a member hidden by hand afterwards is not listed or changed', async () => {
    await list();
    await hide('plain');
    await list();
    expect(JSON.parse(fs.readFileSync(markerFile(), 'utf8')).keptHidden.map((m: any) => m.id)).toEqual(['member']);
    expect(readSidecar('plain').hidden).toBe(true);
  });

  it('waits while collections.json is damaged', async () => {
    fs.writeFileSync(collectionsFile, '[{');
    await list();
    expect(fs.existsSync(markerFile())).toBe(false);
    expect(readSidecar('member').hidden).toBe(true);
    writeCollections([{ id: 'col-1', name: 'Set', modelIds: ['member'] }]);
    await list();
    expect(fs.existsSync(markerFile())).toBe(true);
    expect(readSidecar('member').hidden).toBe(true);
  });
});

describe('restoring a backup', () => {
  const restore = (backupData: any) =>
    request(app).post('/api/restore-munchie-files').send({ backupData, strategy: 'force', collectionsStrategy: 'replace' });
  const file = (id: string, extra: Record<string, unknown>) =>
    ({ originalPath: `${id}-stl-munchie.json`, content: { id, name: id, tags: [], ...extra } });

  it('keeps hidden exactly as the backup has it, members included', async () => {
    seed('member');
    seed('manual');
    await reindex();
    const res = await restore({
      version: '1.1.0',
      files: [file('member', { hidden: true }), file('manual', { hidden: true })],
      collections: [{ id: 'col-1', name: 'Set', modelIds: ['member'] }],
    });
    expect(res.body.success).toBe(true);
    expect(readSidecar('member').hidden).toBe(true);
    expect(readSidecar('manual').hidden).toBe(true);
    expect(await grid()).toEqual([]);
  });
});
