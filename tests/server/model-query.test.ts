import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// Query parameters the paged UI relies on.

const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-query-'));
const collectionsFile = path.join(collectionsDir, 'collections.json');
const previousCollectionsFile = process.env.COLLECTIONS_FILE;

let app: any;
let tmp: { root: string; cleanup: () => void };

function seed(rel: string, data: Record<string, unknown>) {
  const model = path.join(tmp.root, rel);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(model, `solid ${rel}\nendsolid ${rel}\n`);
  writeJson(model.replace(/\.stl$/, '-stl-munchie.json'), { id: rel, name: rel, tags: [], ...data });
}

beforeAll(async () => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
  tmp = createTempModelsDir();
  setServerModelDir(tmp.root);
  const same = '2024-01-01T00:00:00.000Z';
  seed('a.stl', { name: 'Delta', tags: ['red', 'a,b'], isPrinted: true, created: same, parsedImages: ['data:image/png;base64,AAAA'] });
  seed('b.stl', { name: 'Alpha', tags: ['red'], created: same });
  seed('sub/c.stl', { name: 'Charlie', tags: ['blue'], created: '2025-01-01T00:00:00.000Z', hidden: true });
  seed('sub/d.stl', { name: 'Bravo', tags: ['green'], created: '2023-01-01T00:00:00.000Z' });
  fs.writeFileSync(collectionsFile, JSON.stringify([
    { id: 'col-1', name: 'One', modelIds: ['sub/c.stl', 'a.stl', 'gone'], coverModelId: 'sub/d.stl' },
  ]));
  await request(app).post('/api/rebuild-index').send({});
});

afterAll(() => {
  tmp.cleanup();
  if (previousCollectionsFile === undefined) delete process.env.COLLECTIONS_FILE;
  else process.env.COLLECTIONS_FILE = previousCollectionsFile;
});

const get = async (query: string) => (await request(app).get(`/api/models?${query}`)).body;
const names = (models: any[]) => models.map(m => m.name);

describe('GET /api/models query parameters', () => {
  it('filters by collection, combined with the other filters', async () => {
    expect(names(await get('collectionId=col-1&sort=name_asc'))).toEqual(['Charlie', 'Delta']);
    // members are not part of the main grid, whichever filter selects them
    expect(await get('collectionId=col-1&showHidden=false')).toEqual([]);
    expect(await get('collectionId=nope')).toEqual([]);
  });

  it('accepts repeated tag parameters, including tags that contain a comma', async () => {
    expect(names(await get('tag=a%2Cb'))).toEqual(['Delta']);
    expect(names(await get('tag=RED&tag=a%2Cb'))).toEqual(['Delta']);
    expect(await get('tag=red&tag=blue')).toEqual([]);
  });

  it('treats not-printed, the value the sidebar sends, like unprinted', async () => {
    expect(names(await get('printStatus=not-printed&sort=name_asc'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('finds models by file path, ignoring case and slash direction', async () => {
    expect(names(await get('filePath=SUB%5CC.stl&filePath=a.stl&sort=name_asc'))).toEqual(['Charlie', 'Delta']);
  });

  it('breaks ties between equal timestamps by name', async () => {
    expect(names(await get('sort=modified_desc'))).toEqual(['Charlie', 'Alpha', 'Delta', 'Bravo']);
    expect(names(await get('sort=modified_asc'))).toEqual(['Bravo', 'Alpha', 'Delta', 'Charlie']);
  });

  it('pages the sorted result and names the model just before the page', async () => {
    const first = await get('sort=name_asc&page=1&pageSize=3');
    expect(first).toMatchObject({ total: 4, totalPages: 2, page: 1 });
    expect(first.previous).toBeNull();
    const second = await get('sort=name_asc&page=2&pageSize=3');
    expect(names(second.models)).toEqual(['Delta']);
    expect(second.previous).toMatchObject({ name: 'Charlie', created: '2025-01-01T00:00:00.000Z' });
  });

  it('does not let sorting reorder the unsorted listing of a later request', async () => {
    const before = names(await get(''));
    await get('sort=name_desc');
    expect(names(await get(''))).toEqual(before);
  });
});

describe('GET /api/collections/cover-models', () => {
  it('returns the chosen cover and the members with a picture', async () => {
    const res = await request(app).get('/api/collections/cover-models');
    expect(res.status).toBe(200);
    expect(res.body.models.map((m: any) => m.id).sort()).toEqual(['a.stl', 'sub/d.stl']);
  });
});
