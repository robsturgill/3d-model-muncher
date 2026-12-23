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
const restore = (collections: unknown, collectionsStrategy = 'merge', files: unknown[] = []) =>
  request(app).post('/api/restore-munchie-files')
    .send({ backupData: { files, collections }, collectionsStrategy, strategy: 'path-match' });
const sidecars = () => fs.readdirSync(tmp.root).filter(n => n.endsWith('-munchie.json')).sort()
  .map(n => [n, fs.readFileSync(path.join(tmp.root, n), 'utf8')]);
const grid = async () => ((await request(app).get('/api/models?pageSize=0&showHidden=false')).body as any[]).map(m => m.id);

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
  it('writes COLLECTIONS_FILE atomically and keeps the old file as .bak', async () => {
    fs.writeFileSync(collectionsFile, JSON.stringify([{ id: 'old', name: 'Old', modelIds: [] }]));
    const before = fs.readFileSync(collectionsFile, 'utf8');
    const res = await restore([{ id: 'col-1', name: 'Restored', modelIds: ['a'] }], 'replace');
    expect(res.status).toBe(200);
    expect(res.body.collections).toMatchObject({ restored: 1, skipped: 0, strategy: 'replace' });
    expect(stored().map((c: any) => c.id)).toEqual(['col-1']);
    expect(fs.readFileSync(`${collectionsFile}.bak`, 'utf8')).toBe(before);
    expect(fs.existsSync(`${collectionsFile}.tmp`)).toBe(false);
    expect(fs.existsSync(path.join(process.cwd(), 'data', 'collections.json.tmp'))).toBe(false);
  });

  it('puts restored members straight into the computed membership, touching no sidecar', async () => {
    const before = sidecars();
    expect(await grid()).toEqual(['a']);
    await restore([{ id: 'col-1', name: 'Restored', modelIds: ['a'] }]);
    expect(await grid()).toEqual([]); // the grid reflects it at once
    expect(sidecars()).toEqual(before);
    await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }]);
    expect(await grid()).toEqual(['a']);
    expect(sidecars()).toEqual(before);
  });

  it('leaves a model hidden by hand hidden, and never un-hides one', async () => {
    writeJson(path.join(tmp.root, 'a-stl-munchie.json'), { id: 'a', name: 'a', tags: [], hidden: true });
    await request(app).post('/api/rebuild-index').send({});
    const before = sidecars();
    await restore([{ id: 'col-1', name: 'Set', modelIds: ['a'] }]);
    await restore([{ id: 'col-1', name: 'Set', modelIds: [] }], 'replace');
    await restore([], 'replace');
    expect(sidecars()).toEqual(before);
    expect(JSON.parse(before[0][1] as string).hidden).toBe(true);
    expect(await grid()).toEqual([]); // still hidden: nothing re-showed it
  });

  it('accepts empty collections and empty groups, like saving does', async () => {
    const res = await restore([
      { id: 'col-1', name: 'Empty', modelIds: [] },
      { id: 'col-2', name: 'Has empty group', modelIds: ['a'], groups: [{ id: 'g', name: 'Nobody', modelIds: [] }] },
    ]);
    expect(res.status).toBe(200);
    expect(stored().map((c: any) => c.modelIds)).toEqual([[], ['a']]);
    expect(stored()[1].groups).toEqual([{ id: 'g', name: 'Nobody', description: '', modelIds: [] }]);
    const empty = await request(app).post('/api/collections').send({ id: 'col-1', name: 'Empty', modelIds: [] });
    expect(empty.status).toBe(200);
  });

  it('makes duplicate group ids in a backup unique, the same way every time', async () => {
    const groups = [{ id: 'g', name: 'One', modelIds: ['a'] }, { id: 'g', name: 'Two', modelIds: [] }];
    await restore([{ id: 'col-1', name: 'Set', modelIds: ['a'], groups }]);
    expect(stored()[0].groups.map((g: any) => g.id)).toEqual(['g', 'g-2']);
  });

  it('merges by id, backup first, and keeps what the backup does not mention', async () => {
    fs.writeFileSync(collectionsFile, JSON.stringify([
      { id: 'keep', name: 'Mine', modelIds: [] },
      { id: 'col-1', name: 'Old name', modelIds: [] },
    ]));
    await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }]);
    expect(stored().map((c: any) => c.name)).toEqual(['Mine', 'Restored']);
    await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }], 'replace');
    expect(stored().map((c: any) => c.name)).toEqual(['Restored']);
  });

  it('keeps every stored collection when the file already has a repeated id, and says so', async () => {
    fs.writeFileSync(collectionsFile, JSON.stringify([
      { id: 'dup', name: 'First', modelIds: [] },
      { id: 'dup', name: 'Second', modelIds: [] },
    ]));
    const res = await restore([{ id: 'other', name: 'Other', modelIds: [] }]);
    expect(stored().map((c: any) => c.name)).toEqual(['First', 'Second', 'Other']);
    expect(res.body.collections.warnings).toEqual([{ code: 'duplicate_collection_id', id: 'dup', count: 2 }]);
  });

  it('is repeatable: restoring the same backup twice changes nothing the second time', async () => {
    const backup = [{ id: 'col-1', name: 'Set', modelIds: ['a'] }];
    await restore(backup);
    const first = fs.readFileSync(collectionsFile, 'utf8');
    await restore(backup);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(first);
  });
});

describe('a backup with bad collections is refused whole', () => {
  const bad: Array<[string, unknown, RegExp]> = [
    ['collections that are not a list', { name: 'x' }, /not a list/],
    ['an entry that is not an object', ['nope'], /must be an object/],
    ['a missing name', [{ id: 'c1', name: '' }], /Name is required/],
    ['a missing id', [{ name: 'No id', modelIds: [] }], /no id/],
    ['an id that is not a string', [{ id: 7, name: 'x' }], /no id/],
    ['the same id twice', [{ id: 'c1', name: 'A' }, { id: 'c1', name: 'B' }], /used by another collection/],
    ['modelIds that are not a list', [{ id: 'c1', name: 'A', modelIds: 'a' }], /modelIds must be an array/],
    ['a member id that is not a string', [{ id: 'c1', name: 'A', modelIds: ['a', 7] }], /non-empty strings/],
    ['a blank member id', [{ id: 'c1', name: 'A', modelIds: ['a', ' '] }], /non-empty strings/],
    ['tags that are not strings', [{ id: 'c1', name: 'A', tags: [1] }], /tags must contain/],
    ['an over-long name', [{ id: 'c1', name: 'x'.repeat(501) }], /500 characters/],
    ['a group member that is not in the collection', [{ id: 'c1', name: 'A', modelIds: ['a'], groups: [{ name: 'G', modelIds: ['zz'] }] }], /not in the collection/],
    ['a member in two groups', [{ id: 'c1', name: 'A', modelIds: ['a'], groups: [{ name: 'G', modelIds: ['a'] }, { name: 'H', modelIds: ['a'] }] }], /more than one group/],
    ['a good collection next to a bad one', [{ id: 'c1', name: 'Good', modelIds: [] }, { id: 'c2', name: '' }], /Collection 2/],
  ];

  it.each(bad)('%s', async (_label, collections, message) => {
    fs.writeFileSync(collectionsFile, JSON.stringify([{ id: 'mine', name: 'Mine', modelIds: [] }]));
    const collectionsBefore = fs.readFileSync(collectionsFile, 'utf8');
    const sidecarsBefore = sidecars();
    const media = path.join(tmp.root, '.munchie_media');
    const mediaBefore = fs.existsSync(media) ? fs.readdirSync(media) : [];
    for (const collectionsStrategy of ['merge', 'replace']) {
      const res = await restore(collections, collectionsStrategy, [
        { originalPath: 'a-stl-munchie.json', hash: 'x', content: { id: 'a', name: 'changed', tags: ['new'] } },
      ]);
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(message);
    }
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(collectionsBefore);
    expect(fs.existsSync(`${collectionsFile}.bak`)).toBe(false);
    expect(sidecars()).toEqual(sidecarsBefore);
    expect(fs.existsSync(media) ? fs.readdirSync(media) : []).toEqual(mediaBefore);
  });

  it('rejects an unknown strategy', async () => {
    const res = await request(app).post('/api/restore-munchie-files')
      .send({ backupData: { files: [], collections: [] }, collectionsStrategy: 'wipe' });
    expect(res.status).toBe(400);
    const other = await request(app).post('/api/restore-munchie-files')
      .send({ backupData: { files: [] }, strategy: 'yolo' });
    expect(other.status).toBe(400);
  });

  it('rejects too many collections', async () => {
    const many = Array.from({ length: 10001 }, (_, i) => ({ id: `c${i}`, name: 'x', modelIds: [] }));
    const res = await restore(many);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/more than 10000/);
  });

  it('will not write over a damaged collections file, nor touch any sidecar', async () => {
    fs.writeFileSync(collectionsFile, '[{');
    const sidecarsBefore = sidecars();
    const res = await restore([{ id: 'col-1', name: 'Restored', modelIds: [] }], 'replace', [
      { originalPath: 'a-stl-munchie.json', hash: 'x', content: { id: 'a', name: 'changed', tags: ['new'] } },
    ]);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('collections_unreadable');
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe('[{');
    expect(sidecars()).toEqual(sidecarsBefore);
  });

  it('leaves the collections alone when the backup has none', async () => {
    await request(app).post('/api/collections').send({ name: 'Mine', modelIds: ['a'] });
    const res = await request(app).post('/api/restore-munchie-files').send({ backupData: { files: [] }, collectionsStrategy: 'replace' });
    expect(res.status).toBe(200);
    expect(stored().map((c: any) => c.name)).toEqual(['Mine']);
  });
});
