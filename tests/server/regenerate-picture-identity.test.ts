import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { zipSync, strToU8 } from 'fflate';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

const app = require('../../server');

const bytes = (tag: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)]);
const dataUrl = (tag: string) => `data:image/png;base64,${bytes(tag).toString('base64')}`;
const fileName = (tag: string) => `${crypto.createHash('sha256').update(bytes(tag)).digest('hex')}.png`;

/** A 3MF holding a plate picture followed by the given extra pictures. */
const threeMf = (plate: string, ...extra: string[]) =>
  Buffer.from(zipSync({
    '3D/3dmodel.model': strToU8('<?xml version="1.0"?><model><metadata name="Title">T</metadata></model>'),
    'Metadata/plate_1.png': new Uint8Array(bytes(plate)),
    ...Object.fromEntries(extra.map((tag, i) => [`Auxiliaries/Model Pictures/${i}.webp`, new Uint8Array(bytes(tag))])),
  }));

describe('regenerate when the file now yields a different set of pictures', () => {
  let tmp!: { root: string; cleanup: () => void };

  beforeEach(() => {
    tmp = createTempModelsDir();
    setServerModelDir(tmp.root);
  });

  afterEach(() => tmp.cleanup());

  const sidecar = () => path.join(tmp.root, 'm-munchie.json');
  const read = () => JSON.parse(fs.readFileSync(sidecar(), 'utf8'));
  const regenerate = async () => {
    const res = await request(app).post('/api/regenerate-munchie-files').send({ modelIds: ['m'] });
    expect(res.body.errors).toEqual([]);
    return read();
  };
  /** The pictures in the order the app shows them, as media file names. */
  const shown = (data: any) =>
    data.userDefined.imageOrder.map((d: string) => {
      const [kind, i] = d.split(':');
      return kind === 'parsed' ? data.parsedImages[Number(i)] : data.userDefined.images[Number(i)].file;
    });
  const thumbnail = (data: any) => data.parsedImages[Number(data.userDefined.thumbnail.split(':')[1])];

  const seed = (parsedImages: string[], userDefined: Record<string, unknown>) =>
    writeJson(sidecar(), { id: 'm', name: 'm', parsedImages, userDefined });

  it('keeps the chosen pictures and thumbnail when a new one appears in the middle', async () => {
    fs.writeFileSync(path.join(tmp.root, 'm.3mf'), threeMf('A', 'NEW', 'B'));
    seed([dataUrl('A'), dataUrl('B')], { thumbnail: 'parsed:1', imageOrder: ['parsed:1', 'parsed:0'] });

    const saved = await regenerate();

    expect(shown(saved)).toEqual([fileName('B'), fileName('A'), fileName('NEW')]);
    expect(thumbnail(saved)).toBe(fileName('B'));
  });

  it('does the same for a sidecar whose pictures are already files', async () => {
    fs.writeFileSync(path.join(tmp.root, 'm.3mf'), threeMf('A', 'B'));
    seed([dataUrl('A'), dataUrl('B')], {});
    await regenerate(); // stores both as files
    const data = read();
    data.userDefined = { ...data.userDefined, thumbnail: 'parsed:1', imageOrder: ['parsed:1', 'parsed:0'] };
    writeJson(sidecar(), data);
    fs.writeFileSync(path.join(tmp.root, 'm.3mf'), threeMf('A', 'NEW', 'B'));

    const saved = await regenerate();

    expect(shown(saved)).toEqual([fileName('B'), fileName('A'), fileName('NEW')]);
    expect(thumbnail(saved)).toBe(fileName('B'));
  });

  it('keeps positions when the old pictures are all gone, so a re-sliced file keeps its arrangement', async () => {
    fs.writeFileSync(path.join(tmp.root, 'm.3mf'), threeMf('C', 'D'));
    seed([dataUrl('A'), dataUrl('B')], { thumbnail: 'parsed:1', imageOrder: ['parsed:1', 'parsed:0'] });

    const saved = await regenerate();

    expect(shown(saved)).toEqual([fileName('D'), fileName('C')]);
    expect(thumbnail(saved)).toBe(fileName('D'));
  });

  it('does not let a replaced picture take the place of one that moved', async () => {
    // A is replaced by X and B moves to the front: position 0 now belongs to B
    fs.writeFileSync(path.join(tmp.root, 'm.3mf'), threeMf('B', 'X'));
    seed([dataUrl('A'), dataUrl('B')], { thumbnail: 'parsed:1', imageOrder: ['parsed:0', 'parsed:1'] });

    const saved = await regenerate();

    expect(thumbnail(saved)).toBe(fileName('B'));
    expect(shown(saved)).toEqual([fileName('B'), fileName('X')]);
  });
});
