import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

const app = require('../../server');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('regenerate and the order of pictures', () => {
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

  it('keeps the picture order the user chose', async () => {
    const sidecar = addModel('Ordered', '.stl', {
      userDefined: { images: [PNG], thumbnail: 'user:0', imageOrder: ['user:0', 'parsed:7', 'user:0'] },
    });
    const second = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpOiQAAAABJRU5ErkJggg==';
    const data = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
    data.userDefined.images = [PNG, second];
    data.userDefined.imageOrder = ['user:1', 'parsed:7', 'user:0', 'user:1'];
    writeJson(sidecar, data);

    const res = await request(app).post('/api/regenerate-munchie-files').send({ modelIds: ['Ordered'] });

    expect(res.body.errors).toEqual([]);
    const saved = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
    // entries that no longer point at a picture, and repeats, are dropped
    expect(saved.userDefined.imageOrder).toEqual(['user:1', 'user:0']);
    expect(saved.userDefined.thumbnail).toBe('user:0');
  });
});
