import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { describe, it, expect, afterAll } from 'vitest';
import app from '../../server';
import { createTempModelsDir, writeJson, setServerModelDir } from './helpers';

describe('GET /api/model-errors', () => {
  const tmp = createTempModelsDir();
  afterAll(() => tmp.cleanup());

  it('names the sidecars the list has to leave out, until they are repaired', async () => {
    setServerModelDir(tmp.root);
    for (const name of ['good', 'cut', 'empty']) fs.writeFileSync(path.join(tmp.root, `${name}.stl`), name);
    writeJson(path.join(tmp.root, 'good-stl-munchie.json'), { id: 'good', name: 'Good' });
    fs.writeFileSync(path.join(tmp.root, 'cut-stl-munchie.json'), '{"id":');
    fs.writeFileSync(path.join(tmp.root, 'empty-stl-munchie.json'), '');
    await request(app).post('/api/rebuild-index');

    expect((await request(app).get('/api/models?pageSize=0')).body.map((m: any) => m.id)).toEqual(['good']);
    const errors = (await request(app).get('/api/model-errors')).body.errors;
    expect(errors.map((e: any) => e.path).sort()).toEqual(['cut-stl-munchie.json', 'empty-stl-munchie.json']);

    writeJson(path.join(tmp.root, 'cut-stl-munchie.json'), { id: 'cut', name: 'Cut' });
    await request(app).post('/api/rebuild-index');
    expect((await request(app).get('/api/model-errors')).body.errors).toHaveLength(1);
  });
});
