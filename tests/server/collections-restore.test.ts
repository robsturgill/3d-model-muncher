import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// A COLLECTIONS_FILE away from data/: backup and restore must use it too.
const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-restore-'));
const collectionsFile = path.join(collectionsDir, 'elsewhere.json');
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

beforeEach(async () => {
  tmp = createTempModelsDir();
  setServerModelDir(tmp.root);
  for (const name of fs.readdirSync(collectionsDir)) fs.unlinkSync(path.join(collectionsDir, name));
  fs.writeFileSync(path.join(tmp.root, 'a.stl'), 'solid a');
  writeJson(path.join(tmp.root, 'a-stl-munchie.json'), { id: 'a', name: 'a', tags: [] });
  await request(app).post('/api/rebuild-index').send({});
});

afterEach(() => tmp.cleanup());

const stored = () => JSON.parse(fs.readFileSync(collectionsFile, 'utf8'));
const restore = (collections: unknown, collectionsStrategy = 'merge') =>
  request(app).post('/api/restore-munchie-files')
    .send({ backupData: { files: [], collections }, collectionsStrategy });

it('backs up the file named by COLLECTIONS_FILE', async () => {
  await request(app).post('/api/collections').send({ name: 'Mine', modelIds: ['a'] });
  const res = await request(app).post('/api/backup-munchie-files').send({})
    .buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
  const backup = JSON.parse(zlib.gunzipSync(res.body).toString('utf8'));
  expect(backup.collections.map((c: any) => c.name)).toEqual(['Mine']);
});

describe('restoring collections', () => {
  it('repairs what it can and reports what it cannot', async () => {
    const res = await restore([
      {
        id: 'col-1', name: ' Set ', modelIds: ['a', 'a', 7, 'ghost'], coverModelId: 'gone', tags: 'x',
        groups: [
          { id: 'g', name: 'One', modelIds: ['a', 'outsider'], extra: true },
          { id: 'g2', name: 'x'.repeat(900), modelIds: ['a'] },
        ],
      },
      { id: 'col-2', name: '' },
      { id: 'col-3', name: 'Bad', modelIds: 'a' },
      null,
    ]);
    expect(res.body.success).toBe(true);
    expect(res.body.collections).toMatchObject({ restored: 1, skipped: 3, unresolvedModelIds: ['ghost'] });
    expect(res.body.errors).toHaveLength(3);
    const [set] = stored();
    expect(set).toMatchObject({ name: 'Set', modelIds: ['a', 'ghost'], tags: [] });
    expect(set).not.toHaveProperty('coverModelId');
    expect(set.groups[0]).toEqual({ id: 'g', name: 'One', description: '', modelIds: ['a'] });
    expect(set.groups[1].modelIds).toEqual([]);
    expect(set.groups[1].name).toHaveLength(500);
    const list = await request(app).get('/api/models?pageSize=0&showHidden=false');
    expect(list.body).toEqual([]);
  });

  it('never empties the collections because a backup holds nothing usable', async () => {
    await request(app).post('/api/collections').send({ name: 'Mine', modelIds: ['a'] });
    const res = await restore([{ nonsense: true }], 'replace');
    expect(res.body.collections).toMatchObject({ restored: 0, skipped: 1 });
    expect(stored().map((c: any) => c.name)).toEqual(['Mine']);
  });

  it('reports collections that are not a list', async () => {
    const res = await restore({ name: 'x' }, 'replace');
    expect(res.body.errors[0].error).toMatch(/not a list/);
    expect(fs.existsSync(collectionsFile)).toBe(false);
  });

  it('does not duplicate a collection without an id when restored twice', async () => {
    await restore([{ name: 'No id', modelIds: ['a'] }]);
    await restore([{ name: 'No id', modelIds: ['a'] }]);
    expect(stored()).toHaveLength(1);
  });

  it('leaves collections the backup does not mention, and drops them on replace', async () => {
    fs.writeFileSync(collectionsFile, JSON.stringify([{ name: 'Hand written, no id', modelIds: [] }]));
    await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }]);
    expect(stored().map((c: any) => c.name)).toEqual(['Hand written, no id', 'Restored']);
    await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }], 'replace');
    expect(stored().map((c: any) => c.name)).toEqual(['Restored']);
  });

  it('will not write over a damaged collections file', async () => {
    fs.writeFileSync(collectionsFile, '[{');
    const res = await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }], 'replace');
    expect(res.body.collections).toMatchObject({ restored: 0, skipped: 1 });
    expect(res.body.errors[0].error).toMatch(/cannot be read/);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe('[{');
  });
});
