import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// server.js reads COLLECTIONS_FILE once at load, so this suite gets its own.
const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-safety-'));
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

beforeEach(async () => {
  tmp = createTempModelsDir();
  setServerModelDir(tmp.root);
  for (const name of fs.readdirSync(collectionsDir)) fs.unlinkSync(path.join(collectionsDir, name));
  fs.writeFileSync(path.join(tmp.root, 'a.stl'), 'solid a');
  writeJson(path.join(tmp.root, 'a-stl-munchie.json'), { id: 'a', name: 'a', tags: [] });
  await request(app).post('/api/rebuild-index').send({});
});

afterEach(() => tmp.cleanup());

const create = (name: string, modelIds: string[] = ['a']) =>
  request(app).post('/api/collections').send({ name, modelIds });
const namesIn = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')).map((c: any) => c.name);

describe('a damaged collections.json', () => {
  const DAMAGED = '[{"id":"col-1","name":"Precious","modelIds":["a"';

  beforeEach(() => fs.writeFileSync(collectionsFile, DAMAGED));

  it('is reported, not read as "no collections"', async () => {
    const res = await request(app).get('/api/collections');
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, code: 'collections_unreadable' });
    expect(res.body.error).toMatch(/collections\.json\.bak/);
    expect((await request(app).get('/api/collections/cover-models')).status).toBe(500);
  });

  it('is never written over by create, update or delete', async () => {
    expect((await create('New')).status).toBe(500);
    expect((await request(app).post('/api/collections').send({ id: 'col-1', name: 'X' })).status).toBe(500);
    expect((await request(app).delete('/api/collections/col-1')).status).toBe(500);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(DAMAGED);
  });

  it('does not stop models being listed or deleted', async () => {
    const list = await request(app).get('/api/models?pageSize=0');
    expect(list.body.map((m: any) => m.id)).toEqual(['a']);
    const res = await request(app).delete('/api/models/delete').send({ modelIds: ['a'], fileTypes: ['json', 'stl'] });
    expect(res.body.success).toBe(true);
    expect(res.body.collectionsWarning).toMatch(/cannot be read/);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(DAMAGED);
  });

  it.each([['a wrong shape', '{"name":"x"}'], ['entries that are not collections', '[null]']])(
    'includes %s', async (_label, content) => {
      fs.writeFileSync(collectionsFile, content);
      expect((await create('New')).status).toBe(500);
      expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(content);
    });
});

describe('writing collections.json', () => {
  it('a missing file is a normal empty state and the first write creates it without a backup', async () => {
    expect(fs.existsSync(collectionsFile)).toBe(false);
    const res = await request(app).get('/api/collections');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, collections: [] });
    expect((await create('first')).status).toBe(200);
    expect(namesIn(collectionsFile)).toEqual(['first']);
    expect(fs.existsSync(`${collectionsFile}.bak`)).toBe(false);
  });

  it('keeps the previous versions, newest in .bak', async () => {
    for (let i = 1; i <= 8; i++) await create(`c${i}`);
    expect(namesIn(collectionsFile)).toHaveLength(8);
    expect(namesIn(`${collectionsFile}.bak`)).toHaveLength(7);
    expect(namesIn(`${collectionsFile}.bak.4`)).toHaveLength(3);
    expect(fs.existsSync(`${collectionsFile}.bak.5`)).toBe(false);
    expect(fs.existsSync(`${collectionsFile}.tmp`)).toBe(false);
  });

  it('treats an emptied file as damage once there is history', async () => {
    await create('one');
    await create('two');
    fs.writeFileSync(collectionsFile, '');
    expect((await create('three')).status).toBe(500);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe('');
    expect(namesIn(`${collectionsFile}.bak`)).toEqual(['one']);
  });

  it('still starts from an empty file that has no history', async () => {
    fs.writeFileSync(collectionsFile, '');
    expect((await create('first')).status).toBe(200);
  });

  it('leaves the old file whole when the new one cannot be put in place', async () => {
    await create('one');
    const before = fs.readFileSync(collectionsFile, 'utf8');
    fs.mkdirSync(`${collectionsFile}.tmp`); // makes writing the temporary file fail
    try {
      expect((await create('two')).status).toBe(500);
      expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(before);
    } finally {
      fs.rmdirSync(`${collectionsFile}.tmp`);
    }
  });
});
