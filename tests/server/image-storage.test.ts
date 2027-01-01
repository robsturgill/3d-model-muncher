import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { zipSync, strToU8 } from 'fflate';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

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

// --- helpers ---------------------------------------------------------------

/** Run the image migration to the end; returns the finished job. */
async function migrate() {
  await request(app).post('/api/migration/start').send({ confirm: true });
  for (;;) {
    const { body } = await request(app).get('/api/migration/status');
    if (!body.busy) return body.job;
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Bytes that start like a real PNG and differ per tag. */
const pngBytes = (tag: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]);
const png = (tag: string) => `data:image/png;base64,${pngBytes(tag).toString('base64')}`;
const mediaName = (bytes: Buffer, ext = 'png') => `${crypto.createHash('sha256').update(bytes).digest('hex')}.${ext}`;

const mediaDir = () => path.join(tmp.root, '.munchie_media');
const media = () => (fs.existsSync(mediaDir()) ? fs.readdirSync(mediaDir()).sort() : []);
const mediaBytes = (name: string) => fs.readFileSync(path.join(mediaDir(), name));
function putMedia(name: string, bytes: Buffer) {
  fs.mkdirSync(mediaDir(), { recursive: true });
  fs.writeFileSync(path.join(mediaDir(), name), bytes);
}

const sidecarRel = (rel: string) => rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json');
const sidecarPath = (rel: string) => path.join(tmp.root, sidecarRel(rel));
const readSidecar = (rel: string) => JSON.parse(fs.readFileSync(sidecarPath(rel), 'utf8'));

function seed(rel: string, sidecar: Record<string, unknown>) {
  const model = path.join(tmp.root, rel);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(model, `solid ${rel}`);
  writeJson(sidecarPath(rel), { name: path.basename(rel), tags: [], ...sidecar });
}

const reindex = () => request(app).post('/api/rebuild-index').send({});
const save = (body: Record<string, unknown>) => request(app).post('/api/save-model').send(body);
const load = async (id: string) => (await request(app).get(`/api/load-model?id=${encodeURIComponent(id)}`)).body;
const list = async () => (await request(app).get('/api/models?pageSize=0')).body as any[];
const deleteModels = (modelIds: string[]) =>
  request(app).delete('/api/models/delete').send({ modelIds, fileTypes: ['stl', 'json'] });
const thumbnail = (id: string) =>
  request(app).get(`/api/model-thumbnail/${encodeURIComponent(id)}`).buffer(true).parse((res: any, done: any) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

/** Bytes behind each of a saved model's user images, in order. */
const userImageBytes = (rel: string) =>
  readSidecar(rel).userDefined.images.map((i: any) => mediaBytes(i.file).toString('latin1'));
const latin = (tag: string) => pngBytes(tag).toString('latin1');

const userImages = (...tags: string[]) => ({
  images: tags.map(t => ({ id: t, data: png(t) })),
  imageOrder: tags.map((_, i) => `user:${i}`),
});

function threeMf(thumb: Buffer) {
  return Buffer.from(zipSync({
    'Metadata/thumbnail.png': new Uint8Array(thumb),
    '3D/3dmodel.model': strToU8('<?xml version="1.0"?><model><metadata name="Title">T</metadata></model>'),
  }));
}

const upload = (name: string, bytes: Buffer) => request(app).post('/api/upload-models').attach('files', bytes, name);

// --- content-derived names -------------------------------------------------

describe('media file names come from the image content', () => {
  beforeEach(async () => {
    // Same model hash, as for two copies of one file
    seed('one.stl', { id: 'one', hash: 'samehash0000aaaa' });
    seed('two.stl', { id: 'two', hash: 'samehash0000aaaa' });
    await reindex();
  });

  it('keeps different user images of two models with the same hash apart', async () => {
    await save({ id: 'one', userDefined: userImages('X') });
    await save({ id: 'two', userDefined: userImages('Y') });

    expect(userImageBytes('one.stl')).toEqual([latin('X')]);
    expect(userImageBytes('two.stl')).toEqual([latin('Y')]);
    expect(readSidecar('one.stl').userDefined.images[0]).toEqual({ id: 'X', file: mediaName(pngBytes('X')) });
  });

  it('stores identical bytes once', async () => {
    await save({ id: 'one', userDefined: userImages('S') });
    await save({ id: 'two', userDefined: userImages('S') });
    expect(media()).toEqual([mediaName(pngBytes('S'))]);
  });

  it('keeps the survivor when an image is removed and another added', async () => {
    await save({ id: 'one', userDefined: userImages('A', 'B') });
    const before = await load('one');
    await save({ id: 'one', userDefined: { ...before.userDefined, images: [before.userDefined.images[1]] } });
    const after = await load('one');
    await save({
      id: 'one',
      userDefined: { ...after.userDefined, images: [...after.userDefined.images, { id: 'C', data: png('C') }] },
    });

    expect(userImageBytes('one.stl')).toEqual([latin('B'), latin('C')]);
    expect(media()).toEqual([mediaName(pngBytes('B')), mediaName(pngBytes('C'))].sort());
  });

  it('never overwrites a media file, and keeps the image inline if the name is taken by other bytes', async () => {
    const name = mediaName(pngBytes('A'));
    putMedia(name, Buffer.from('something else'));
    await save({ id: 'one', userDefined: userImages('A') });

    expect(mediaBytes(name).toString()).toBe('something else');
    expect(readSidecar('one.stl').userDefined.images[0].data).toBe(png('A'));
  });

  it('accepts media URLs the client sends back as bare strings or without a file field', async () => {
    await save({ id: 'one', userDefined: userImages('A', 'B') });
    const full = await load('one');
    const [a, b] = full.userDefined.images;
    await save({ id: 'one', userDefined: { ...full.userDefined, images: [a.data, { id: 'B', data: b.data }] } });

    expect(userImageBytes('one.stl')).toEqual([latin('A'), latin('B')]);
    expect(JSON.stringify(readSidecar('one.stl'))).not.toContain('/api/media/');
  });
});

// --- deleting media ----------------------------------------------------------

describe('media files are deleted only when nothing references them', () => {
  const legacy = 'abcdefabcdef_user_0.png';
  const v2 = (id: string, ...files: string[]) => ({
    id,
    imageVersion: 2,
    parsedImages: [],
    userDefined: { images: files.map((file, i) => ({ id: String(i), file })) },
  });
  const removeAllImages = (id: string) => save({ id, userDefined: { images: [], imageOrder: [] } });

  beforeEach(() => putMedia(legacy, pngBytes('legacy')));

  it('deletes a removed image nobody else uses', async () => {
    seed('a.stl', v2('a', legacy));
    await reindex();
    await removeAllImages('a');
    expect(media()).toEqual([]);
  });

  it('keeps an image another model still uses, under an old-style name too', async () => {
    seed('a.stl', v2('a', legacy));
    seed('sub/b.stl', v2('b', legacy));
    await reindex();

    await removeAllImages('a');
    expect(media()).toEqual([legacy]);
    await removeAllImages('b');
    expect(media()).toEqual([]);
  });

  it('counts sidecars the listing skips', async () => {
    seed('a.stl', v2('a', legacy));
    writeJson(sidecarPath('gone.stl'), v2('gone', legacy)); // no model file
    await reindex();
    await removeAllImages('a');
    expect(media()).toEqual([legacy]);
  });

  it('counts sidecars written after the last check', async () => {
    seed('a.stl', v2('a', legacy));
    seed('b.stl', v2('b'));
    await reindex();
    await removeAllImages('b');
    writeJson(sidecarPath('b.stl'), v2('b', legacy));
    await removeAllImages('a');
    expect(media()).toEqual([legacy]);
  });

  it('deletes nothing while a sidecar cannot be read', async () => {
    seed('a.stl', v2('a', legacy));
    await reindex();
    fs.writeFileSync(sidecarPath('broken.stl'), '{"imageVersion": 2, "userDefined": {');
    await removeAllImages('a');
    expect(media()).toEqual([legacy]);
  });

  it('keeps an image a collection points at', async () => {
    seed('a.stl', v2('a', legacy));
    fs.writeFileSync(collectionsFile, JSON.stringify([{ id: 'c', name: 'c', modelIds: [], images: [`/api/media/${legacy}`] }]));
    await reindex();
    await removeAllImages('a');
    expect(media()).toEqual([legacy]);
  });

  it('removes a deleted model\'s images but keeps shared ones', async () => {
    const own = 'abcdefabcdef_parsed_0.png';
    putMedia(own, pngBytes('own'));
    seed('a.stl', { ...v2('a', legacy), parsedImages: [own] });
    seed('b.stl', v2('b', legacy));
    await reindex();

    await deleteModels(['a']);
    expect(media()).toEqual([legacy]);
    await deleteModels(['b']);
    expect(media()).toEqual([]);
  });

  it('cleans up after sidecars removed through /api/delete-models', async () => {
    seed('a.stl', v2('a', legacy));
    await reindex();
    await request(app).post('/api/delete-models').send({ files: [sidecarRel('a.stl')] });
    expect(media()).toEqual([]);
  });
});

// --- invalid image data ------------------------------------------------------

describe('invalid image data is never written out or lost', () => {
  const bad = [
    ['broken base64', 'data:image/png;base64,!!!not-base64!!!'],
    ['truncated base64', `${png('A').slice(0, -3)}`],
    ['bytes that are not an image', `data:image/png;base64,${Buffer.from('foo').toString('base64')}`],
    ['empty payload', 'data:image/png;base64,'],
  ];

  it.each(bad)('save-model keeps %s inline', async (_label, data) => {
    seed('a.stl', { id: 'a' });
    await reindex();
    const res = await save({ id: 'a', userDefined: { images: [{ id: 'x', data }] } });

    expect(res.status).toBe(200);
    expect(readSidecar('a.stl').userDefined.images[0].data).toBe(data);
    expect(media()).toEqual([]);
  });

  it('migration extracts the good images and reports the bad one', async () => {
    const data = 'data:image/png;base64,@@@@';
    seed('a.stl', { id: 'a', parsedImages: [png('good'), data] });
    await reindex();
    const job = await migrate();

    expect(job).toMatchObject({ migrated: 1, errorCount: 1 });
    expect(readSidecar('a.stl').parsedImages).toEqual([mediaName(pngBytes('good')), data]);
    expect(media()).toEqual([mediaName(pngBytes('good'))]);
    // the listing must not point the grid at the inline string as if it were a file
    seed('b.stl', { id: 'b', imageVersion: 2, parsedImages: [data] });
    await reindex();
    expect((await list()).find(m => m.id === 'b').thumbnailUrl).toBe('/api/model-thumbnail/b');
  });

  it('keeps images inline, and still saves, when the media folder cannot be written', async () => {
    fs.writeFileSync(mediaDir(), 'a file where the folder should be');
    seed('a.stl', { id: 'a' });
    await reindex();
    const res = await save({ id: 'a', notes: 'kept', userDefined: userImages('A') });

    expect(res.status).toBe(200);
    expect(readSidecar('a.stl')).toMatchObject({ notes: 'kept' });
    expect(readSidecar('a.stl').userDefined.images[0].data).toBe(png('A'));
  });

  it('names the file after what the bytes are, not what the label says', async () => {
    const jpeg = Buffer.from('ffd8ffe000104a464946', 'hex');
    seed('a.stl', { id: 'a', parsedImages: [`data:image/png;base64,${jpeg.toString('base64')}`] });
    await reindex();
    await migrate();
    expect(media()).toEqual([mediaName(jpeg, 'jpg')]);
  });
});

// --- thumbnail endpoint ------------------------------------------------------

describe('GET /api/model-thumbnail/:id', () => {
  const images = { parsedImages: [png('P')], userDefined: { images: [{ id: 'u', data: png('U') }] } };
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['v1 parsed', { ...images }, 'P'],
    ['v1 user', { ...images, userDefined: { ...images.userDefined, thumbnail: 'user:0' } }, 'U'],
    ['v2 parsed', { imageVersion: 2, parsedImages: ['aaaaaaaaaaaa_parsed_0.png'] }, 'P'],
    ['v2 user', { imageVersion: 2, parsedImages: ['aaaaaaaaaaaa_parsed_0.png'], userDefined: { thumbnail: 'user:0', images: [{ id: 'u', file: 'aaaaaaaaaaaa_user_0.png' }] } }, 'U'],
    ['v2 user only', { imageVersion: 2, parsedImages: [], userDefined: { images: [{ id: 'u', file: 'aaaaaaaaaaaa_user_0.png' }] } }, 'U'],
    ['v2 with an image left inline', { imageVersion: 2, parsedImages: [png('P')] }, 'P'],
  ];

  it.each(cases)('serves the %s thumbnail', async (_label, sidecar, expected) => {
    putMedia('aaaaaaaaaaaa_parsed_0.png', pngBytes('P'));
    putMedia('aaaaaaaaaaaa_user_0.png', pngBytes('U'));
    seed('a.stl', { id: 'a', ...sidecar });
    await reindex();

    const res = await thumbnail('a');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
    expect((res.body as Buffer).toString('latin1')).toBe(latin(expected));
  });

  it('answers 404 when the file is gone', async () => {
    seed('a.stl', { id: 'a', imageVersion: 2, parsedImages: ['nope.png'] });
    await reindex();
    expect((await thumbnail('a')).status).toBe(404);
  });
});

// --- new sidecars are v2 -----------------------------------------------------

describe('new sidecars are written as v2', () => {
  it('upload stores the 3MF picture as a file', async () => {
    const res = await upload('up.3mf', threeMf(pngBytes('T')));
    expect(res.body.success).toBe(true);

    const saved = readSidecar('uploads/up.3mf');
    expect(saved.imageVersion).toBe(2);
    expect(saved.parsedImages).toEqual([mediaName(pngBytes('T'))]);
    expect(saved.userDefined.thumbnail).toBe('parsed:0');
    expect(mediaBytes(saved.parsedImages[0])).toEqual(pngBytes('T'));
    expect((await list())[0].thumbnailUrl).toBe(`/api/media/${saved.parsedImages[0]}`);
  });

  it('upload marks a model without pictures as v2', async () => {
    await upload('plain.stl', Buffer.from('solid plain\nendsolid plain'));
    expect(readSidecar('uploads/plain.stl').imageVersion).toBe(2);
    expect(media()).toEqual([]);
  });

  it.each([false, true])('scan writes v2 and leaves existing v1 sidecars alone (stream=%s)', async (stream) => {
    seed('old.3mf', { id: 'old', parsedImages: [png('old')] });
    fs.writeFileSync(path.join(tmp.root, 'new.3mf'), threeMf(pngBytes('new')));
    await request(app).post('/api/scan-models').send({ fileType: '3mf', stream });

    expect(readSidecar('new.3mf')).toMatchObject({ imageVersion: 2, parsedImages: [mediaName(pngBytes('new'))] });
    expect(readSidecar('old.3mf').parsedImages).toEqual([png('old')]);
    expect(readSidecar('old.3mf').imageVersion).toBeUndefined();
  });

  it('regenerate keeps user images of a model with no embedded pictures', async () => {
    seed('a.stl', { id: 'a', notes: 'mine', userDefined: userImages('A') });
    await reindex();
    const res = await request(app).post('/api/regenerate-munchie-files').send({ modelIds: ['a'] });

    expect(res.body.success).toBe(true);
    expect(readSidecar('a.stl')).toMatchObject({ imageVersion: 2, notes: 'mine' });
    expect(userImageBytes('a.stl')).toEqual([latin('A')]);
    expect((await load('a')).userDefined.images[0].data).toBe(`/api/media/${mediaName(pngBytes('A'))}`);
  });

  it('regenerate keeps already extracted user images and drops the replaced picture', async () => {
    fs.writeFileSync(path.join(tmp.root, 'm.3mf'), threeMf(pngBytes('new')));
    putMedia('aaaaaaaaaaaa_parsed_0.png', pngBytes('stale'));
    putMedia('aaaaaaaaaaaa_user_0.png', pngBytes('U'));
    writeJson(sidecarPath('m.3mf'), {
      id: 'm', name: 'm', imageVersion: 2, parsedImages: ['aaaaaaaaaaaa_parsed_0.png'],
      userDefined: { images: [{ id: 'u', file: 'aaaaaaaaaaaa_user_0.png' }] },
    });
    await reindex();
    await request(app).post('/api/regenerate-munchie-files').send({ modelIds: ['m'] });

    expect(readSidecar('m.3mf').parsedImages).toEqual([mediaName(pngBytes('new'))]);
    expect(userImageBytes('m.3mf')).toEqual([latin('U')]);
    expect(media()).toEqual([mediaName(pngBytes('new')), 'aaaaaaaaaaaa_user_0.png'].sort());
  });
});
