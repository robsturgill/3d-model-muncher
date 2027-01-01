import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-groups-'));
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

beforeEach(() => fs.writeFileSync(collectionsFile, '[]'));

const ids = (collection: any) => collection.groups.map((g: any) => g.id);
const save = (body: any) => request(app).post('/api/collections').send(body);

describe('duplicate group ids', () => {
  const groups = [
    { id: 'g', name: 'One', modelIds: ['a'] },
    { id: 'g', name: 'Two', modelIds: ['b'] },
    { id: 'g-2', name: 'Three', modelIds: [] },
  ];

  it('are made unique on write', async () => {
    const res = await save({ name: 'Set', modelIds: ['a', 'b'], groups });
    expect(ids(res.body.collection)).toEqual(['g', 'g-3', 'g-2']);
  });

  it('already stored are told apart on read, the same way every time, without rewriting', async () => {
    const raw = JSON.stringify([{ id: 'col-1', name: 'Set', modelIds: ['a', 'b'], groups }]);
    fs.writeFileSync(collectionsFile, raw);
    const read = async () => ids((await request(app).get('/api/collections')).body.collections[0]);
    expect(await read()).toEqual(['g', 'g-3', 'g-2']);
    expect(await read()).toEqual(['g', 'g-3', 'g-2']);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(raw);
    const renamed = await save({ id: 'col-1', name: 'Renamed' });
    expect(ids(renamed.body.collection)).toEqual(['g', 'g-3', 'g-2']);
  });
});
