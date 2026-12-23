import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

const collectionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cols-images-'));
const collectionsFile = path.join(collectionsDir, 'collections.json');
const previousCollectionsFile = process.env.COLLECTIONS_FILE;

// Smallest thing the media store accepts as a PNG
const png = (tag: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]);
const dataUrl = (tag: string) => `data:image/png;base64,${png(tag).toString('base64')}`;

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
});

afterEach(() => tmp.cleanup());

const reindex = () => request(app).post('/api/rebuild-index').send({});
const get = async () => (await request(app).get('/api/collections')).body.collections;
const storedImages = () => JSON.parse(fs.readFileSync(collectionsFile, 'utf8'))[0].images as string[];
const picture = async (url: string) => (await request(app).get(url).buffer(true).parse((r, done) => {
  const chunks: Buffer[] = [];
  r.on('data', (c: Buffer) => chunks.push(c));
  r.on('end', () => done(null, Buffer.concat(chunks)));
})).body as Buffer;

describe('collection pictures', () => {
  it('are stored as files and sent to the client as URLs', async () => {
    await reindex();
    const res = await request(app).post('/api/collections').send({ name: 'Set', modelIds: ['a'], images: [dataUrl('one')] });
    const [url] = res.body.collection.images;
    expect(url).toMatch(/^\/api\/media\/[0-9a-f]{64}\.png$/);
    expect(storedImages()[0]).toBe(url.slice('/api/media/'.length));
    expect((await get())[0].images).toEqual([url]);
    expect(await picture(url)).toEqual(png('one'));

    // what the client sends back on the next save
    await request(app).post('/api/collections').send({ id: res.body.collection.id, name: 'Set', images: [url, dataUrl('two')] });
    expect(storedImages()).toHaveLength(2);
    expect(storedImages().join()).not.toContain('data:');
  });

  it('already inline are moved to files once, keeping the original file', async () => {
    const original = JSON.stringify([{ id: 'col-1', name: 'Old', modelIds: ['a'], images: [dataUrl('old'), 'data:image/svg+xml;base64,PHN2Zy8+'] }]);
    fs.writeFileSync(collectionsFile, original);
    await reindex();
    await request(app).get('/api/models?pageSize=0');

    const [url, svg] = (await get())[0].images;
    expect(await picture(url)).toEqual(png('old'));
    expect(svg).toBe('data:image/svg+xml;base64,PHN2Zy8+'); // not a kind we store: left where it is
    expect(fs.readFileSync(`${collectionsFile}.pre-upgrade`, 'utf8')).toBe(original);
  });

  it('stay available to the previous version after their model picture goes', async () => {
    writeJson(path.join(tmp.root, 'a-stl-munchie.json'), { id: 'a', name: 'a', tags: [] });
    await reindex();
    await request(app).post('/api/save-model').send({ id: 'a', parsedImages: [dataUrl('shared')] });
    const res = await request(app).post('/api/collections').send({ name: 'Set', images: [dataUrl('shared')] });
    await request(app).post('/api/collections').send({ id: res.body.collection.id, name: 'Set', images: [] });
    await request(app).delete('/api/models/delete').send({ modelIds: ['a'], fileTypes: ['json', 'stl'] });
    // collections.json.bak still shows it
    expect(await picture(res.body.collection.images[0])).toEqual(png('shared'));
  });

  it('go into backups and come back', async () => {
    await reindex();
    await request(app).post('/api/collections').send({ name: 'Set', modelIds: ['a'], images: [dataUrl('kept')] });
    const res = await request(app).post('/api/backup-munchie-files').send({})
      .buffer(true).parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    const backup = JSON.parse(zlib.gunzipSync(res.body).toString('utf8'));
    const [name] = backup.collections[0].images;
    fs.unlinkSync(path.join(tmp.root, '.munchie_media', name));
    fs.unlinkSync(collectionsFile);
    await request(app).post('/api/restore-munchie-files').send({ backupData: backup });
    expect(await picture((await get())[0].images[0])).toEqual(png('kept'));
  });
});
