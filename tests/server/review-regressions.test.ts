import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// Regressions for the defects found by the final verification pass.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-v1-'));
const collectionsFile = path.join(scratch, 'collections.json');
const saved = { cols: process.env.COLLECTIONS_FILE, backups: process.env.MUNCHIE_BACKUP_DIR };

let app: any;
let migration: any;
let modelIndex: any;
let tmp: { root: string; cleanup: () => void };
let backups: string;
let run = 0;

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  app = require('../../server');
  migration = require('../../server-utils/migration');
  modelIndex = require('../../server-utils/modelIndex');
});

afterAll(() => {
  for (const [key, value] of [['COLLECTIONS_FILE', saved.cols], ['MUNCHIE_BACKUP_DIR', saved.backups]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  tmp = createTempModelsDir();
  backups = path.join(scratch, `backups-${++run}`);
  process.env.MUNCHIE_BACKUP_DIR = backups;
  setServerModelDir(tmp.root);
  fs.writeFileSync(collectionsFile, '[]');
});

afterEach(() => tmp.cleanup());

const png = (tag: string) =>
  `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]).toString('base64')}`;
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');
const sidecarPath = (rel: string) =>
  path.join(tmp.root, rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json'));
const readSidecar = (rel: string) => JSON.parse(fs.readFileSync(sidecarPath(rel), 'utf8'));
const media = () => {
  const dir = path.join(tmp.root, '.munchie_media');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};

function seed(rel: string, data: Record<string, unknown> = {}, content = `solid ${rel}`) {
  fs.writeFileSync(path.join(tmp.root, rel), content);
  writeJson(sidecarPath(rel), { id: rel.replace(/\W+/g, '-'), name: rel, tags: [], hash: md5(content), ...data });
}

const rebuild = () => request(app).post('/api/rebuild-index').send({});
const restore = (backupData: unknown, extra: Record<string, unknown> = {}) =>
  request(app).post('/api/restore-munchie-files').send({ backupData, strategy: 'force', ...extra });

async function convert() {
  const res = await request(app).post('/api/migration/start').send({ confirm: true });
  expect(res.body.started).toBe(true);
  for (;;) {
    const status = await request(app).get('/api/migration/status');
    if (status.body.job?.state !== 'running') return;
    await new Promise((r) => setTimeout(r, 10));
  }
}
const undo = () => request(app).post('/api/migration/rollback').send({});

describe('restoring collections an earlier version accepted', () => {
  const legacy = [
    {
      id: 'c1', name: 'n'.repeat(600), description: 'd'.repeat(6000), modelIds: [],
      tags: ['t'.repeat(150), '  ', ''], images: [''],
    },
    { id: 'c1', name: 'Same id', modelIds: [] },
  ];

  it('restores them, and the sidecars, keeping a repeated id with a warning', async () => {
    seed('a.stl', { notes: 'damaged' });
    await rebuild();
    const res = await restore({
      files: [{ originalPath: 'a-stl-munchie.json', content: { id: 'a-stl', name: 'a', tags: [], notes: 'backed up' } }],
      collections: legacy,
    });
    expect(res.status).toBe(200);
    expect(readSidecar('a.stl').notes).toBe('backed up');
    const stored = JSON.parse(fs.readFileSync(collectionsFile, 'utf8'));
    expect(stored.map((c: any) => c.id)).toEqual(['c1', 'c1']);
    expect(stored[0].description).toHaveLength(6000);
    expect(stored[0].tags).toEqual(['t'.repeat(150)]);
    expect(res.body.collections.warnings).toEqual([{ code: 'duplicate_collection_id', id: 'c1', count: 2 }]);
  });

  it('adds nothing when the same backup is merged over itself', async () => {
    expect((await restore({ files: [], collections: legacy })).status).toBe(200);
    const first = fs.readFileSync(collectionsFile, 'utf8');
    expect((await restore({ files: [], collections: legacy })).status).toBe(200);
    expect(fs.readFileSync(collectionsFile, 'utf8')).toBe(first);
  });
});

it('keeps the original when two backup entries restore to the same file', async () => {
  seed('a.stl', { name: 'original' });
  await rebuild();
  const entry = (name: string) => ({ originalPath: 'a-stl-munchie.json', content: { id: 'a-stl', name, tags: [] } });
  const res = await restore({ files: [entry('first'), entry('second')] });
  expect(res.body.restored).toHaveLength(1);
  expect(res.body.skipped[0].reason).toMatch(/same file/);
  const kept = path.join(backups, res.body.previousVersions, 'files', 'a-stl-munchie.json');
  expect(JSON.parse(fs.readFileSync(kept, 'utf8')).name).toBe('original');
});

describe('/api/model-thumbnail', () => {
  it.each(['text/html', 'image/svg+xml'])('never serves an inline %s document', async (type) => {
    seed('a.stl', { parsedImages: [`data:${type};base64,${Buffer.from('<script>1</script>').toString('base64')}`] });
    await rebuild();
    expect((await request(app).get('/api/model-thumbnail/a-stl')).status).toBe(404);
  });

  it('serves an inline raster picture without content sniffing', async () => {
    seed('a.stl', { parsedImages: [png('a')] });
    await rebuild();
    const res = await request(app).get('/api/model-thumbnail/a-stl');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
