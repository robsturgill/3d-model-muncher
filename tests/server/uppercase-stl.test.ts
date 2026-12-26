import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

const app = require('../../server');

describe('regenerate and scan on a library with upper-case .STL files', () => {
  let tmp!: { root: string; cleanup: () => void };

  beforeEach(() => {
    tmp = createTempModelsDir();
    setServerModelDir(tmp.root);
  });

  afterEach(() => tmp.cleanup());

  const addModel = (name: string, ext: string, data: Record<string, unknown> = {}) => {
    fs.writeFileSync(path.join(tmp.root, name + ext), `solid ${name}`);
    const sidecar = path.join(tmp.root, `${name}-stl-munchie.json`);
    writeJson(sidecar, { id: name, name, ...data });
    return sidecar;
  };

  it('regenerates an upper-case .STL model addressed by id', async () => {
    const sidecar = addModel('Bracket', '.STL', { notes: 'keep me' });

    const res = await request(app).post('/api/regenerate-munchie-files').send({ modelIds: ['Bracket'] });

    expect(res.body.errors).toEqual([]);
    expect(res.body.processed).toBe(1);
    const saved = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
    expect(saved.notes).toBe('keep me');
    expect(saved.hash).toBeTruthy();
  });

  it('does not report sidecars that have a model as orphans', async () => {
    addModel('lower', '.stl');
    addModel('Upper', '.STL');
    writeJson(path.join(tmp.root, 'gone-stl-munchie.json'), { id: 'gone', name: 'gone' });

    const res = await request(app).post('/api/scan-models').send({ fileType: 'stl' });

    expect(res.body.orphanMunchies).toEqual(['gone-stl-munchie.json']);
  });

  it('reports a sidecar left behind when only the other kind of model remains', async () => {
    // STL sidecar next to a 3MF, and 3MF sidecar next to an STL
    fs.writeFileSync(path.join(tmp.root, 'only3mf.3mf'), 'x');
    writeJson(path.join(tmp.root, 'only3mf-stl-munchie.json'), { id: 'a', name: 'a' });
    addModel('onlystl', '.stl');
    writeJson(path.join(tmp.root, 'onlystl-munchie.json'), { id: 'b', name: 'b' });
    // A 3MF whose own name ends in -stl is not an orphan
    fs.writeFileSync(path.join(tmp.root, 'part-stl.3mf'), 'x');
    writeJson(path.join(tmp.root, 'part-stl-munchie.json'), { id: 'c', name: 'c' });

    const res = await request(app).post('/api/scan-models').send({ fileType: 'stl' });

    expect([...res.body.orphanMunchies].sort()).toEqual(['only3mf-stl-munchie.json', 'onlystl-munchie.json']);
  });

  it('leaves the .STL ending out of a name taken from the file', async () => {
    const sidecar = path.join(tmp.root, 'Noname-stl-munchie.json');
    fs.writeFileSync(path.join(tmp.root, 'Noname.STL'), 'solid Noname');
    writeJson(sidecar, { id: 'Noname' });

    const res = await request(app).post('/api/regenerate-munchie-files').send({ modelIds: ['Noname'] });

    expect(res.body.errors).toEqual([]);
    expect(JSON.parse(fs.readFileSync(sidecar, 'utf8')).name).toBe('Noname');
  });

});
