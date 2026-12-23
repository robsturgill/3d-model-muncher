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

