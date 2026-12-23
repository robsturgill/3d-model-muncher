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

  describe('moving the ones already inline', () => {
    const legacy = () => JSON.stringify([
      { id: 'col-1', name: 'Old', modelIds: ['a'], images: [dataUrl('first'), dataUrl('second')] },
      { id: 'col-2', name: 'Other', description: 'keep me', modelIds: [], tags: ['x'], images: [dataUrl('third')] },
    ]);
    const onDisk = () => fs.readFileSync(collectionsFile, 'utf8');
    const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
    const migrate = async () => {
      await reindex();
      await request(app).get('/api/models?pageSize=0');
    };

    it('are still sent as they are until the move has happened, and reading writes nothing', async () => {
      fs.writeFileSync(collectionsFile, legacy());
      const body = await get();
      expect(body[0].images[0]).toBe(dataUrl('first'));
      expect(body[1].images[0]).toBe(dataUrl('third'));
      expect(onDisk()).toBe(legacy());
      expect(filesIn(collectionsDir)).toEqual(['collections.json']);
    });

    it('leave no data URL in the list once moved, and every picture is intact', async () => {
      fs.writeFileSync(collectionsFile, legacy());
      await migrate();
      const list = await get();
      expect(JSON.stringify(list)).not.toContain('data:');
      expect(await picture(list[0].images[0])).toEqual(png('first'));
      expect(await picture(list[0].images[1])).toEqual(png('second'));
      expect(await picture(list[1].images[0])).toEqual(png('third'));
      // nothing but the pictures changed
      expect(list[1]).toMatchObject({ id: 'col-2', name: 'Other', description: 'keep me', tags: ['x'] });
      expect(list[0].modelIds).toEqual(['a']);
      // the previous contents are kept
      expect(fs.readFileSync(`${collectionsFile}.pre-upgrade`, 'utf8')).toBe(legacy());
      expect(fs.readFileSync(`${collectionsFile}.bak`, 'utf8')).toBe(legacy());
    });

    it('are moved only once: moving again changes no file', async () => {
      fs.writeFileSync(collectionsFile, legacy());
      await migrate();
      const stored = onDisk();
      const collectionFiles = filesIn(collectionsDir);
      const media = filesIn(path.join(tmp.root, '.munchie_media'));
      expect(media).toHaveLength(3);

      // A different models folder starts the upgrade check again
      const again = createTempModelsDir();
      try {
        fs.cpSync(path.join(tmp.root, '.munchie_media'), path.join(again.root, '.munchie_media'), { recursive: true });
        fs.writeFileSync(path.join(again.root, 'a.stl'), 'solid a');
        writeJson(path.join(again.root, 'a-stl-munchie.json'), { id: 'a', name: 'a', tags: [] });
        setServerModelDir(again.root);
        await migrate();
        expect(onDisk()).toBe(stored);
        expect(filesIn(collectionsDir)).toEqual(collectionFiles);
        expect(filesIn(path.join(again.root, '.munchie_media'))).toEqual(media);
      } finally {
        again.cleanup();
        setServerModelDir(tmp.root);
      }
    });

    it('stay whole when they are not intact images', async () => {
      const damaged = 'data:image/png;base64,iVBORw0KGgo=@@@@';
      const original = JSON.stringify([{ id: 'col-1', name: 'Old', modelIds: ['a'], images: [damaged, svg] }]);
      fs.writeFileSync(collectionsFile, original);
      await migrate();
      expect(onDisk()).toBe(original);
      expect((await get())[0].images).toEqual([damaged, svg]);
      expect(filesIn(path.join(tmp.root, '.munchie_media'))).toEqual([]);
      expect(fs.existsSync(`${collectionsFile}.pre-upgrade`)).toBe(false);
    });

    it('stay whole when the media folder cannot be written', async () => {
      fs.writeFileSync(path.join(tmp.root, '.munchie_media'), 'a file where the folder should be');
      fs.writeFileSync(collectionsFile, legacy());
      await migrate();
      expect(onDisk()).toBe(legacy());
      const list = await get();
      expect(list[0].images).toEqual([dataUrl('first'), dataUrl('second')]);
      expect(list[1].images).toEqual([dataUrl('third')]);
      expect(fs.existsSync(`${collectionsFile}.pre-upgrade`)).toBe(false);
    });

    it('move the ones that can be stored and leave the others in the same collection', async () => {
      fs.writeFileSync(collectionsFile, JSON.stringify([{ id: 'col-1', name: 'Mixed', modelIds: ['a'], images: [dataUrl('ok'), svg] }]));
      await migrate();
      const [url, rest] = (await get())[0].images;
      expect(await picture(url)).toEqual(png('ok'));
      expect(rest).toBe(svg);
    });

    it('saved with a picture that cannot be stored keep it inline instead of dropping it', async () => {
      const res = await request(app).post('/api/collections').send({ name: 'Set', images: [svg] });
      expect(res.body.collection.images).toEqual([svg]);
      expect(storedImages()).toEqual([svg]);
    });
  });
});
