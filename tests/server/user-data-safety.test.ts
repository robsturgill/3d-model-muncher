import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

// Nothing a user wrote may be lost by regenerating, uploading or saving.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-userdata-'));
const collectionsFile = path.join(scratch, 'collections.json');
const saved = { cols: process.env.COLLECTIONS_FILE, backups: process.env.MUNCHIE_BACKUP_DIR };

let app: any;
let tmp: { root: string; cleanup: () => void };

beforeAll(() => {
  process.env.COLLECTIONS_FILE = collectionsFile;
  process.env.MUNCHIE_BACKUP_DIR = path.join(scratch, 'backups');
  app = require('../../server');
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
  setServerModelDir(tmp.root);
  fs.writeFileSync(collectionsFile, '[]');
});

afterEach(() => tmp.cleanup());

const at = (rel: string) => path.join(tmp.root, rel);
const sidecarRel = (rel: string) => rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json');
const readSidecar = (rel: string) => JSON.parse(fs.readFileSync(at(sidecarRel(rel)), 'utf8'));
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');

function seed(rel: string, data: Record<string, unknown> = {}, content = `solid ${rel}`) {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), content);
  writeJson(at(sidecarRel(rel)), { id: rel.replace(/\W+/g, '-'), name: rel, tags: [], hash: md5(content), ...data });
}

const rebuild = () => request(app).post('/api/rebuild-index').send({});

describe('regenerating', () => {
  const mine = {
    name: 'My renamed planter',
    designer: 'Me',
    gcodeData: { printTime: '9h', filaments: [] },
    created: '2020-01-02T03:04:05.000Z',
  };

  it.each([
    ['ids', { modelIds: ['planter-stl'] }],
    ['paths', { filePaths: ['planter.stl'] }],
  ])('by %s keeps the name, designer, G-code data and creation date', async (_how, body) => {
    seed('planter.stl', mine);
    await rebuild();

    const res = await request(app).post('/api/regenerate-munchie-files').send(body);

    expect(res.body.errors).toEqual([]);
    expect(readSidecar('planter.stl')).toMatchObject(mine);
  });

  it('fills in a name when the sidecar has none', async () => {
    seed('planter.stl', { name: '' });
    await request(app).post('/api/regenerate-munchie-files').send({ filePaths: ['planter.stl'] });
    expect(readSidecar('planter.stl').name).toBeTruthy();
  });
});

describe('a damaged sidecar', () => {
  const damaged = '{"id":"vase-stl","notes":"precious text",';

  beforeEach(() => {
    seed('vase.stl');
    fs.writeFileSync(at('vase-stl-munchie.json'), damaged);
  });

  const onDisk = () => fs.readFileSync(at('vase-stl-munchie.json'), 'utf8');

  it('is not overwritten by saving', async () => {
    const res = await request(app).post('/api/save-model').send({ filePath: 'vase-stl-munchie.json', tags: ['new'] });
    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(onDisk()).toBe(damaged);
  });

  it('is not overwritten by regenerating', async () => {
    const res = await request(app).post('/api/regenerate-munchie-files').send({ filePaths: ['vase.stl'] });
    expect(res.body.success).toBe(false);
    expect(res.body.errors[0].error).toMatch(/damaged/i);
    expect(onDisk()).toBe(damaged);
  });

  it('is replaced when it is empty, as there is nothing to lose', async () => {
    fs.writeFileSync(at('vase-stl-munchie.json'), '');
    const res = await request(app).post('/api/save-model').send({ filePath: 'vase-stl-munchie.json', tags: ['new'] });
    expect(res.status).toBe(200);
    expect(JSON.parse(onDisk()).tags).toEqual(['new']);
  });
});

describe('uploading over an existing sidecar', () => {
  const upload = (name: string, content: string) =>
    request(app).post('/api/upload-models').attach('files', Buffer.from(content), name);
  const notes = { notes: 'MY NOTES', tags: ['keep-me'], id: 'part-id' };

  it('keeps what the user wrote when the model file had been removed', async () => {
    seed('uploads/part.stl', notes);
    fs.unlinkSync(at('uploads/part.stl'));

    const res = await upload('part.stl', 'solid again');

    expect(res.body.errors).toEqual([]);
    expect(res.body.saved).toEqual(['uploads/part.stl']);
    expect(readSidecar('uploads/part.stl')).toMatchObject(notes);
  });

  it('gives a name that differs only in the extension case its own sidecar', async () => {
    seed('uploads/part.stl', notes);

    const res = await upload('part.STL', 'solid other');

    expect(res.body.errors).toEqual([]);
    expect(res.body.saved[0]).not.toBe('uploads/part.STL');
    expect(readSidecar('uploads/part.stl')).toMatchObject(notes);
    expect(readSidecar(res.body.saved[0]).notes || '').toBe('');
  });

  it('leaves a damaged leftover sidecar alone', async () => {
    seed('uploads/part.stl');
    fs.unlinkSync(at('uploads/part.stl'));
    fs.writeFileSync(at('uploads/part-stl-munchie.json'), '{"notes":"precious",');

    const res = await upload('part.stl', 'solid again');

    expect(res.body.saved[0]).not.toBe('uploads/part.stl');
    expect(fs.readFileSync(at('uploads/part-stl-munchie.json'), 'utf8')).toBe('{"notes":"precious",');
  });
});
