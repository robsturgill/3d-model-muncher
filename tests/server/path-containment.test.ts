import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { zipSync } from 'fflate';
import { createTempModelsDir, setServerModelDir, writeJson } from './helpers';

const app = require('../../server');

/**
 * Every endpoint that takes a path, name or id must stay inside the models
 * folder. The layout puts a sibling whose name starts like the root next to it,
 * and a linked folder inside the root that leads there.
 */
let tmp: { root: string; cleanup: () => void };
let root: string;
let outside: string;

const sidecar = (id: string, extra: object = {}) => ({ id, name: id, hash: `h-${id}`, fileSize: '0 MB', ...extra });
const SECRET = 'do-not-leak';

/** A .gcode.3mf: a zip holding one plate. */
// (under jsdom fflate takes some byte arrays for folders; this form it reads)
const gcodeArchive = () =>
  Buffer.from(zipSync({ 'Metadata/plate_1.gcode': new Uint8Array(Buffer.from('; new gcode')) }));

/** Names and contents of everything outside the models folder. */
function outsideState(): string {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (full === root) continue;
      if (entry.isDirectory()) {
        found.push(`${full}/`);
        walk(full);
      } else found.push(`${full}=${fs.readFileSync(full, 'utf8')}`);
    }
  };
  walk(tmp.root);
  return found.sort().join('\n');
}

let before: string;

beforeEach(() => {
  tmp = createTempModelsDir();
  root = path.join(tmp.root, 'models');
  outside = path.join(tmp.root, 'models-private');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'x.3mf'), 'outside model');
  writeJson(path.join(outside, 'x-munchie.json'), sidecar('outside-id', { notes: SECRET }));
  fs.writeFileSync(path.join(outside, 'x.gcode'), `; ${SECRET}`);
  fs.writeFileSync(path.join(root, 'sub', 'in.stl'), 'solid a\nendsolid a\n');
  writeJson(path.join(root, 'sub', 'in-stl-munchie.json'), sidecar('inside-id'));
  fs.symlinkSync(outside, path.join(root, 'link'), 'junction');
  setServerModelDir(root);
  before = outsideState();
});

afterEach(() => {
  // the link goes first, so cleanup never follows it
  fs.unlinkSync(path.join(root, 'link'));
  tmp.cleanup();
});

/** Ways of naming `file` in the folder beside the models folder. */
const escapes = (file: string): Array<[string, string]> => [
  ['dot-dot', `../models-private/${file}`],
  ['dot-dot below a folder', `sub/../../models-private/${file}`],
  ['absolute', `{outside}/${file}`],
  ['backslashes', `..\\models-private\\${file}`],
  ['linked folder', `link/${file}`],
  ['NUL byte', `sub/a\0/../../models-private/${file}`],
];

// the folder beside the root only exists once a test is running
const at = (name: string) => name.replace('{outside}', () => outside);

describe('resolveInside', () => {
  const { resolveInside } = require('../../server-utils/safePath');

  it('returns the resolved path for names inside the root', () => {
    for (const name of ['sub/in.stl', 'new/deeper/file.json', 'Vase..final.stl', '．．/fullwidth.stl', '%2e%2e/x.stl', 'sub/../sub/in.stl']) {
      expect(resolveInside(root, name)).toBe(path.resolve(root, name));
    }
    expect(resolveInside(root, path.join(root, 'sub', 'in.stl'))).toBe(path.join(root, 'sub', 'in.stl'));
  });

  it('refuses everything that leaves the root', () => {
    for (const [, name] of escapes('x.3mf').filter(([how]) => how !== 'backslashes')) {
      expect(resolveInside(root, at(name))).toBeNull();
    }
    for (const bad of ['..', '../models-private', `${root}-private/x`, 'link', 'link/new/file', 42, undefined, ['a']]) {
      expect(resolveInside(root, bad)).toBeNull();
    }
  });

  it('gives the root itself only when asked to', () => {
    expect(resolveInside(root, '.')).toBeNull();
    expect(resolveInside(root, '.', { allowRoot: true })).toBe(root);
  });

  // Windows needs extra rights to link a file
  it.skipIf(process.platform === 'win32')('follows a linked file, and a root that is itself a link', () => {
    fs.symlinkSync(path.join(outside, 'x.3mf'), path.join(root, 'linked.3mf'));
    expect(resolveInside(root, 'linked.3mf')).toBe(path.join(root, 'linked.3mf'));
    const alias = path.join(tmp.root, 'alias');
    fs.symlinkSync(root, alias, 'junction');
    try {
      expect(resolveInside(alias, 'sub/in.stl')).toBe(path.join(alias, 'sub', 'in.stl'));
      expect(resolveInside(alias, 'link/x.3mf')).toBeNull();
    } finally {
      fs.unlinkSync(alias);
    }
  });
});

describe('endpoints refuse paths outside the models folder', () => {
  it.each(escapes('x-munchie.json'))('load-model: %s', async (_how, filePath) => {
    const res = await request(app).get('/api/load-model').query({ filePath: at(filePath) });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });

  it.each(['%2e%2e%2fmodels-private%2fx-munchie.json', '..%2Fmodels-private%2Fx-munchie.json', 'sub%2F%00%2F..%2F..%2Fmodels-private%2Fx-munchie.json'])(
    'load-model, percent-encoded in the address: %s', async (encoded) => {
      const res = await request(app).get(`/api/load-model?filePath=${encoded}`);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(res.body)).not.toContain(SECRET);
    });

  it.each(escapes('x-munchie.json'))('save-model: %s', async (how, filePath) => {
    const res = await request(app).post('/api/save-model').send({ filePath: at(filePath), notes: 'overwritten' });
    // here a backslash is an ordinary character, so that name lands inside
    if (how === 'backslashes' && path.sep === '/') expect(res.status).toBe(200);
    else expect(res.status).toBeGreaterThanOrEqual(400);
    expect(outsideState()).toBe(before);
  });

  it.each(['.', 'sub/..'])('save-model: the models folder itself (%s)', async (filePath) => {
    const res = await request(app).post('/api/save-model').send({ filePath, notes: 'n' });
    expect(res.status).toBe(403);
    expect(outsideState()).toBe(before);
  });

  it.each(['page.html', 'sub/script.svg', 'sub/in.gcode'])('save-model writes sidecars only: %s', async (filePath) => {
    const res = await request(app).post('/api/save-model').send({ filePath, notes: '<script>alert(1)</script>' });
    expect(res.status).toBe(400);
    expect(fs.existsSync(path.join(root, filePath))).toBe(false);
  });

  it.each(escapes('x.3mf'))('regenerate-munchie-files: %s', async (_how, filePath) => {
    const res = await request(app).post('/api/regenerate-munchie-files').send({ filePaths: [at(filePath)] });
    expect(res.body.processed).toBe(0);
    expect(res.body.errors).toHaveLength(1);
    expect(outsideState()).toBe(before);
  });

  it.each(escapes('x.gcode'))('parse-gcode reading: %s', async (_how, gcodeFilePath) => {
    const res = await request(app).post('/api/parse-gcode')
      .field('modelFilePath', 'sub/in.stl').field('storageMode', 'parse-only').field('gcodeFilePath', at(gcodeFilePath));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });

  it.each([
    ...escapes('x.3mf'),
    ['the models folder', '/models/'],
    ['the models folder as a dot', '.'],
  ])('parse-gcode saving: %s', async (_how, modelFileUrl) => {
    const res = await request(app).post('/api/parse-gcode')
      .field('modelFilePath', 'sub/in.stl').field('modelFileUrl', at(modelFileUrl))
      .field('storageMode', 'save-and-link').field('overwrite', 'true')
      .attach('file', Buffer.from('; new gcode'), 'up.gcode');
    if (_how === 'backslashes' && res.status === 200) {
      // a backslash is an ordinary character here: the file lands inside
      expect(res.body.success).toBe(true);
    } else {
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect(outsideState()).toBe(before);
  });

  it.each(['../models-private', '../models-evil', 'link/new-folder', 'sub/../../escaped', 'a\0b'])(
    'create-model-folder: %s', async (folder) => {
      const res = await request(app).post('/api/create-model-folder').send({ folder });
      expect(res.status).toBe(400);
      expect(outsideState()).toBe(before);
    });

  it('create-model-folder still creates folders inside', async () => {
    const res = await request(app).post('/api/create-model-folder').send({ folder: ' /new//Vase..ünï/ ' });
    expect(res.body).toMatchObject({ success: true, created: true, path: 'new/Vase..ünï' });
    const again = await request(app).post('/api/create-model-folder').send({ folder: '.' });
    expect(again.body).toMatchObject({ success: true, created: false, path: '' });
  });

  it.each(['../models-private', 'link', 'link/deeper'])('upload-models destination: %s', async (destination) => {
    const res = await request(app).post('/api/upload-models')
      .field('destinations', JSON.stringify([destination]))
      .attach('files', Buffer.from('solid a\nendsolid a\n'), 'up.stl');
    expect(res.status).toBe(200);
    expect(outsideState()).toBe(before);
  });

  it.each(escapes('x.3mf'))('delete-models: %s', async (_how, file) => {
    const res = await request(app).post('/api/delete-models').send({ files: [at(file)] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toEqual([]);
    expect(outsideState()).toBe(before);
  });

  it('delete-models does not index a sidecar outside the folder', async () => {
    fs.writeFileSync(path.join(root, 'junk.txt'), 'x');
    const res = await request(app).post('/api/delete-models')
      .send({ files: ['junk.txt', '../models-private/x-munchie.json'] });
    expect(res.body.deleted).toEqual(['junk.txt']);
    const loaded = await request(app).get('/api/load-model').query({ id: 'outside-id' });
    expect(loaded.status).toBe(404);
    await request(app).delete('/api/models/delete').send({ modelIds: ['outside-id'], fileTypes: ['3mf', 'json'] });
    expect(outsideState()).toBe(before);
  });

  it.each(escapes('x.3mf'))('verify-file: %s', async (how, file) => {
    const res = await request(app).post('/api/verify-file').send({ path: at(file) });
    // a leading slash is stripped, so an absolute path names a file inside
    if (how === 'absolute' || res.status === 200) expect(res.body.exists).toBe(false);
    else expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('verify-file still answers for names inside', async () => {
    const res = await request(app).post('/api/verify-file').send({ path: '/sub/in.stl' });
    expect(res.body).toMatchObject({ success: true, exists: true, isFile: true });
  });

  it.each(escapes('x.3mf'))('validate-3mf: %s', async (how, file) => {
    const res = await request(app).get('/api/validate-3mf').query({ file: at(file) });
    expect(res.body.valid).not.toBe(true);
    expect(res.body.size).toBeUndefined();
    if (['dot-dot', 'linked folder', 'NUL byte'].includes(how)) expect(res.status).toBe(403);
  });

  it.each(['../models-private/x', '..%2fmodels-private%2fx', 'link/x', 'a\0b'])('ids are not paths: %s', async (id) => {
    const loaded = await request(app).get('/api/load-model').query({ id });
    expect(loaded.status).toBe(404);
    const thumb = await request(app).get(`/api/model-thumbnail/${encodeURIComponent(id)}`);
    expect(thumb.status).toBe(404);
    const saved = await request(app).post('/api/save-model').send({ id, notes: 'n' });
    expect(saved.status).toBe(404);
    await request(app).delete('/api/models/delete').send({ modelIds: [id] });
    await request(app).post('/api/regenerate-munchie-files').send({ modelIds: [id] });
    expect(outsideState()).toBe(before);
  });

  it.each(['/models/%2e%2e/models-private/x.gcode', '/models/..%2fmodels-private%2fx.gcode', '/api/media/%2e%2e%2f%2e%2e%2fmodels-private%2fx.gcode'])(
    'static files: %s', async (url) => {
      const res = await request(app).get(url);
      expect(res.text ?? '').not.toContain(SECRET);
    });

  it('a backup cannot write through a linked folder', async () => {
    const backupData = {
      version: '2',
      files: [{
        relativePath: 'link/x-munchie.json', originalPath: 'link/x-munchie.json', hash: 'h', id: 'outside-id',
        jsonData: sidecar('outside-id', { notes: 'overwritten' }),
      }],
    };
    await request(app).post('/api/restore-munchie-files').send({ backupData, strategy: 'path-match' });
    expect(outsideState()).toBe(before);
  });
});

describe('the cost of a request path is bounded', () => {
  const { resolveInside } = require('../../server-utils/safePath');
  const deep = (segments: number) => 'b/'.repeat(segments) + 'c.json';

  /** Calls made to the file system while `run` runs. */
  function fsCalls(run: () => void): number {
    const spies = (['statSync', 'lstatSync', 'realpathSync', 'existsSync'] as const).map((name) => vi.spyOn(fs, name));
    try {
      run();
      return spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  }

  it.each([
    ['too long', `${'n'.repeat(4090)}/c.json`],
    ['too many segments', deep(256)],
    ['too many backslash segments', 'b\\'.repeat(300)],
    ['huge', deep(40000)],
    ['huge but resolving to a short one', `${'a/../'.repeat(1000)}c.json`],
  ])('refuses a path that is %s without touching the disk', (_how, name) => {
    let result: unknown = 'not run';
    expect(fsCalls(() => { result = resolveInside(root, name); })).toBe(0);
    expect(result).toBeNull();
  });

  it('allows a path at the segment limit, and stops at the first folder that is missing', () => {
    let result: unknown;
    expect(fsCalls(() => { result = resolveInside(root, deep(255)); })).toBeLessThan(10);
    expect(result).toBe(path.resolve(root, deep(255)));
  });

  it('counts the folders below the root only, however the path is written', () => {
    for (const name of [deep(255), path.join(root, deep(255))]) {
      expect(resolveInside(root, name)).toBe(path.resolve(root, deep(255)));
    }
    expect(resolveInside(root, path.join(root, deep(256)))).toBeNull();
  });

  it('looks at each existing folder of a deep path once', () => {
    fs.mkdirSync(path.join(root, 'b/'.repeat(100)), { recursive: true });
    const statSync = vi.spyOn(fs, 'statSync');
    try {
      expect(resolveInside(root, deep(100))).not.toBeNull();
      expect(statSync.mock.calls.length).toBeLessThanOrEqual(101);
    } finally {
      statSync.mockRestore();
    }
  });

  it('refuses when the real location of a folder cannot be read', () => {
    const realpath = vi.spyOn(fs, 'realpathSync').mockImplementation(() => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    });
    try {
      expect(resolveInside(root, 'sub/in.stl')).toBeNull();
    } finally {
      realpath.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('refuses a folder that cannot be looked at', () => {
    fs.symlinkSync(path.join(root, 'loop'), path.join(root, 'loop'));
    for (const name of ['loop', 'loop/x.json']) expect(resolveInside(root, name)).toBeNull();
  });

  const absurd = 'b/'.repeat(40000) + 'c.json'; // about 80 KB

  it.each([
    ['verify-file', () => request(app).post('/api/verify-file').send({ path: absurd })],
    ['load-model', () => request(app).get('/api/load-model').query({ filePath: deep(300) })],
    ['save-model', () => request(app).post('/api/save-model').send({ filePath: absurd, notes: 'n' })],
    ['validate-3mf', () => request(app).get('/api/validate-3mf').query({ file: deep(300) })],
    ['create-model-folder', () => request(app).post('/api/create-model-folder').send({ folder: absurd })],
    ['parse-gcode reading', () => request(app).post('/api/parse-gcode')
      .field('modelFilePath', 'sub/in.stl').field('storageMode', 'parse-only').field('gcodeFilePath', absurd)],
    ['parse-gcode saving', () => request(app).post('/api/parse-gcode')
      .field('modelFilePath', 'sub/in.stl').field('modelFileUrl', absurd).field('storageMode', 'save-and-link')
      .attach('file', Buffer.from('; g'), 'up.gcode')],
  ])('%s answers 400 to an absurd path, quickly', async (_how, send) => {
    const started = Date.now();
    const res = await send();
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/too long/i);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  describe('a long list given to delete-models', () => {
    /** Sends 20 slow-to-check paths, calling `meanwhile` as soon as other work gets a turn. */
    async function sendSlowList(meanwhile: (checked: number) => void) {
      const stat = fs.statSync;
      const folder = path.join(root, 'sub');
      let checked = 0;
      const spy = vi.spyOn(fs, 'statSync').mockImplementation(((file: fs.PathLike, options?: fs.StatSyncOptions) => {
        if (file === folder) {
          if (checked++ === 0) setImmediate(() => meanwhile(checked));
          for (const until = Date.now() + 5; Date.now() < until;);
        }
        return stat(file, options);
      }) as typeof fs.statSync);
      try {
        return await request(app).post('/api/delete-models').send({ files: [...Array(19).fill('sub/none.stl'), 'sub/in.stl'] });
      } finally {
        spy.mockRestore();
      }
    }

    it('lets other requests in between', async () => {
      let turnAfter = 0;
      const res = await sendSlowList((checked) => { turnAfter = checked; });
      expect(res.body.deleted).toEqual(['sub/in.stl']);
      expect(turnAfter).toBeGreaterThan(0);
      expect(turnAfter).toBeLessThan(20);
    });

    it('deletes nothing when a restore started meanwhile', async () => {
      const migration = require('../../server-utils/migration');
      let busy: { mockRestore: () => void } | undefined;
      try {
        const res = await sendSlowList(() => { busy = vi.spyOn(migration, 'busy').mockReturnValue('restore'); });
        expect(res.status).toBe(409);
        expect(fs.existsSync(path.join(root, 'sub', 'in.stl'))).toBe(true);
      } finally {
        busy?.mockRestore();
      }
    });
  });

  it('routes that take a list report each absurd path', async () => {
    const started = Date.now();
    const deleted = await request(app).post('/api/delete-models').send({ files: [absurd, 'sub/in.stl'] });
    expect(deleted.body.deleted).toEqual(['sub/in.stl']);
    expect(deleted.body.errors).toHaveLength(1);
    const regenerated = await request(app).post('/api/regenerate-munchie-files').send({ filePaths: [absurd] });
    expect(regenerated.body.errors).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

// Windows needs extra rights to link a file
describe.skipIf(process.platform === 'win32')('save-and-link does not write through a linked file', () => {
  const save = (upload: string, body: Buffer, overwrite: boolean) => {
    const req = request(app).post('/api/parse-gcode')
      .field('modelFilePath', 'sub/in.stl').field('modelFileUrl', '/models/sub/in.stl').field('storageMode', 'save-and-link');
    if (overwrite) req.field('overwrite', 'true');
    return req.attach('file', body, upload);
  };
  const text = Buffer.from('; new gcode');

  it.each([
    ['in.gcode', 'up.gcode', text],
    ['in.gcode.3mf', 'up.gcode.3mf', gcodeArchive()],
  ])('leading outside (%s)', async (target, upload, body) => {
    fs.symlinkSync(path.join(outside, 'x.gcode'), path.join(root, 'sub', target));
    for (const overwrite of [false, true]) {
      const res = await save(upload, body, overwrite);
      expect(res.body.error).toMatch(/link/);
      expect(res.status).toBe(403);
      expect(outsideState()).toBe(before);
    }
  });

  it('leading nowhere yet', async () => {
    fs.symlinkSync(path.join(outside, 'new.gcode'), path.join(root, 'sub', 'in.gcode'));
    const res = await save('up.gcode', text, true);
    expect(res.status).toBe(403);
    expect(outsideState()).toBe(before);
  });

  it('leading to another file in the library', async () => {
    fs.writeFileSync(path.join(root, 'other.gcode'), '; keep');
    fs.symlinkSync(path.join(root, 'other.gcode'), path.join(root, 'sub', 'in.gcode'));
    const res = await save('up.gcode', text, true);
    expect(res.status).toBe(403);
    expect(fs.readFileSync(path.join(root, 'other.gcode'), 'utf8')).toBe('; keep');
  });

  it('still overwrites an ordinary file', async () => {
    fs.writeFileSync(path.join(root, 'sub', 'in.gcode'), '; old');
    const res = await save('up.gcode', text, true);
    expect(res.body.success).toBe(true);
    expect(fs.readFileSync(path.join(root, 'sub', 'in.gcode'), 'utf8')).toBe('; new gcode');
  });
});

describe('ordinary requests still work', () => {
  it('saves and loads by relative and absolute path inside the folder', async () => {
    for (const filePath of ['sub/in-stl-munchie.json', path.join(root, 'sub', 'in-stl-munchie.json'), 'sub/in.stl']) {
      const saved = await request(app).post('/api/save-model').send({ filePath, notes: `via ${filePath}` });
      expect(saved.status).toBe(200);
    }
    const loaded = await request(app).get('/api/load-model').query({ filePath: 'sub/in-stl-munchie.json' });
    expect(loaded.body.notes).toBe('via sub/in.stl');
  });

  it('saves G-code beside the model', async () => {
    const res = await request(app).post('/api/parse-gcode')
      .field('modelFilePath', 'sub/in.stl').field('modelFileUrl', '/models/sub/in.stl').field('storageMode', 'save-and-link')
      .attach('file', Buffer.from('; new gcode'), 'up.gcode');
    expect(res.body.success).toBe(true);
    expect(fs.readFileSync(path.join(root, 'sub', 'in.gcode'), 'utf8')).toBe('; new gcode');
  });
});
