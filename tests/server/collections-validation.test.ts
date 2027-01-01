import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// server.js reads COLLECTIONS_FILE once at load, so this suite gets its own.
const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-valid-'));
const collectionsFile = path.join(collectionsDir, 'collections.json');
const previousCollectionsFile = process.env.COLLECTIONS_FILE;

let app: any;

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
});

afterAll(() => {
  if (previousCollectionsFile === undefined) delete process.env.COLLECTIONS_FILE;
  else process.env.COLLECTIONS_FILE = previousCollectionsFile;
});

beforeEach(() => {
  for (const name of fs.readdirSync(collectionsDir)) fs.unlinkSync(path.join(collectionsDir, name));
  fs.writeFileSync(collectionsFile, '[]');
});

const save = (body: any) => request(app).post('/api/collections').send(body);
const raw = () => fs.readFileSync(collectionsFile, 'utf8');

describe('POST /api/collections validation', () => {
  const bad: Array<[string, any, RegExp]> = [
    ['a missing name', { modelIds: [] }, /Name is required/],
    ['a blank name', { name: '   ' }, /Name is required/],
    ['a name that is not text', { name: 5 }, /Name must be a string/],
    ['an over-long name', { name: 'x'.repeat(501) }, /500 characters/],
    ['an over-long description', { name: 'A', description: 'x'.repeat(5001) }, /5000 characters/],
    ['a description that is not text', { name: 'A', description: {} }, /description must be a string/],
    ['modelIds that are not a list', { name: 'A', modelIds: 'a' }, /modelIds must be an array/],
    ['a member id that is not a string', { name: 'A', modelIds: ['a', 7] }, /non-empty strings/],
    ['a blank member id', { name: 'A', modelIds: [''] }, /non-empty strings/],
    ['too many members', { name: 'A', modelIds: Array.from({ length: 100001 }, (_, i) => `m${i}`) }, /more than 100000/],
    ['tags that are not a list', { name: 'A', tags: 'x' }, /tags must be an array/],
    ['a tag that is not text', { name: 'A', tags: ['ok', null] }, /tags must contain/],
    ['too many tags', { name: 'A', tags: Array.from({ length: 201 }, (_, i) => `t${i}`) }, /more than 200/],
    ['images that are not text', { name: 'A', images: [1] }, /images must contain/],
    ['too many images', { name: 'A', images: Array.from({ length: 51 }, (_, i) => `i${i}`) }, /more than 50/],
    ['groups that are not a list', { name: 'A', groups: {} }, /groups must be an array/],
    ['a group member outside the collection', { name: 'A', modelIds: ['a'], groups: [{ name: 'G', modelIds: ['b'] }] }, /not in the collection/],
    ['a cover that is not text', { name: 'A', coverModelId: 3 }, /coverModelId must be a string/],
    ['an id that is not text', { id: 3, name: 'A' }, /id must be a string/],
  ];

  it.each(bad)('rejects %s with a 400 and writes nothing', async (_label, body, message) => {
    const before = raw();
    const res = await save(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false });
    expect(res.body.error).toMatch(message);
    expect(raw()).toBe(before);
    expect(fs.existsSync(`${collectionsFile}.bak`)).toBe(false);
  });

  it('rejects a bad update without changing the stored collection', async () => {
    const { body } = await save({ name: 'Set', modelIds: ['a'], tags: ['t'] });
    const before = raw();
    const res = await save({ id: body.collection.id, name: 'Set', modelIds: ['a', 5] });
    expect(res.status).toBe(400);
    expect(raw()).toBe(before);
  });

  it('answers an update of an unknown id with 404, never by creating it', async () => {
    const res = await save({ id: 'col-made-up', name: 'Set' });
    expect(res.status).toBe(404);
    expect(raw()).toBe('[]');
  });

  it('leaves fields out of an update unchanged', async () => {
    const { body } = await save({ name: 'Set', category: 'Desk', tags: ['t'], images: [], modelIds: ['a'] });
    const res = await save({ id: body.collection.id, name: 'Renamed' });
    expect(res.body.collection).toMatchObject({ name: 'Renamed', category: 'Desk', tags: ['t'], modelIds: ['a'] });
  });
});

describe('empty collections and groups are allowed everywhere', () => {
  it('create, update and clearing all accept no models, and keep the emptied group', async () => {
    const created = await save({ name: 'Empty' });
    expect(created.status).toBe(200);
    expect(created.body.collection.modelIds).toEqual([]);
    const id = created.body.collection.id;

    const filled = await save({ id, name: 'Empty', modelIds: ['a'], groups: [{ id: 'g', name: 'Group', modelIds: ['a'] }] });
    expect(filled.body.collection.groups[0].modelIds).toEqual(['a']);

    const cleared = await save({ id, name: 'Empty', modelIds: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.collection.modelIds).toEqual([]);
    expect(cleared.body.collection.groups).toEqual([{ id: 'g', name: 'Group', description: '', modelIds: [] }]);

    const emptyGroup = await save({ id, name: 'Empty', modelIds: [], groups: [{ name: 'Nobody', modelIds: [] }] });
    expect(emptyGroup.status).toBe(200);
    expect(emptyGroup.body.collection.groups.map((g: any) => g.name)).toEqual(['Nobody']);
  });
});

describe('duplicate collection ids', () => {
  it('are never created: ids come from the server and are unique', async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 30; i++) ids.add((await save({ name: `Set ${i}` })).body.collection.id);
    expect(ids.size).toBe(30);
    expect(JSON.parse(raw())).toHaveLength(30);
  });

  it('a client cannot make one by sending an id', async () => {
    const first = await save({ name: 'One' });
    const again = await save({ id: first.body.collection.id, name: 'Two' });
    expect(again.status).toBe(200); // an update of the same collection
    expect(JSON.parse(raw())).toHaveLength(1);
  });

  describe('already in the file', () => {
    const stored = () => [
      { id: 'dup', name: 'First', modelIds: ['a'], groups: [] },
      { id: 'dup', name: 'Second', modelIds: ['b'], groups: [] },
      { id: 'solo', name: 'Solo', modelIds: [], groups: [{ id: 'g', name: 'X', modelIds: [] }, { id: 'g', name: 'Y', modelIds: [] }] },
    ];

    it('are listed with a warning, and none is dropped or rewritten', async () => {
      fs.writeFileSync(collectionsFile, JSON.stringify(stored()));
      const before = raw();
      const res = await request(app).get('/api/collections');
      expect(res.body.collections.map((c: any) => c.name)).toEqual(['First', 'Second', 'Solo']);
      expect(res.body.warnings).toEqual(expect.arrayContaining([
        { code: 'duplicate_collection_id', id: 'dup', count: 2 },
        { code: 'duplicate_group_id', collectionId: 'solo', id: 'g', count: 2 },
      ]));
      expect(raw()).toBe(before);
    });

    it('an update changes the first one only, deterministically, and warns', async () => {
      fs.writeFileSync(collectionsFile, JSON.stringify(stored()));
      const res = await save({ id: 'dup', name: 'Renamed', modelIds: ['a'] });
      expect(res.body.warnings).toContainEqual({ code: 'duplicate_collection_id', id: 'dup', count: 2 });
      const after = JSON.parse(raw());
      expect(after.map((c: any) => c.name)).toEqual(['Renamed', 'Second', 'Solo']);
      expect(after[1]).toEqual(stored()[1]);
    });

    it('a delete removes the first one only', async () => {
      fs.writeFileSync(collectionsFile, JSON.stringify(stored()));
      const res = await request(app).delete('/api/collections/dup');
      expect(res.status).toBe(200);
      expect(JSON.parse(raw()).map((c: any) => c.name)).toEqual(['Second', 'Solo']);
    });
  });
});
