// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { createTempModelsDir, writeJson } from './helpers';

const require = createRequire(import.meta.url);
const modelIndex = require('../../server-utils/modelIndex');

let tmp: { root: string; cleanup: () => void };
let cacheDir: string;
let cacheFile: string;

beforeEach(() => {
  tmp = createTempModelsDir();
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-cache-'));
  cacheFile = path.join(cacheDir, 'index-cache.json');
  modelIndex.configureCache(null);
});

afterEach(() => {
  modelIndex.configureCache(null);
  tmp.cleanup();
  for (const f of fs.readdirSync(cacheDir)) fs.unlinkSync(path.join(cacheDir, f));
  fs.rmdirSync(cacheDir);
});

const sidecar = (rel: string) =>
  path.join(tmp.root, rel.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.3mf$/i, '-munchie.json'));

function seed(rel: string, data: Record<string, unknown> = {}) {
  const model = path.join(tmp.root, rel);
  fs.mkdirSync(path.dirname(model), { recursive: true });
  fs.writeFileSync(model, `solid ${rel}`);
  writeJson(sidecar(rel), { id: rel, name: path.basename(rel), tags: [], ...data });
}

/** Everything the server can ask the index, in listing order. */
const snapshot = () => JSON.parse(JSON.stringify({
  all: modelIndex.getAll(),
  paths: modelIndex.getAll().map((m: any) => modelIndex.getMunchieJsonPath(m.id)),
  errors: modelIndex.getErrors().sort((a: any, b: any) => a.path.localeCompare(b.path)),
  size: modelIndex.size(),
}));

const freshSnapshot = () => {
  modelIndex.buildIndex(tmp.root);
  return snapshot();
};

async function saveCacheFor() {
  modelIndex.configureCache(cacheFile);
  modelIndex.buildIndex(tmp.root);
  await modelIndex.saveCache();
}

describe('incremental updates', () => {
  it('keeps the listing order of a rebuild after a model is updated or added', () => {
    seed('a.stl');
    seed('c/d.stl');
    seed('e.stl');
    modelIndex.buildIndex(tmp.root);

    seed('a.stl', { notes: 'changed' });
    modelIndex.refresh(sidecar('a.stl'));
    seed('b.stl');
    modelIndex.refresh(sidecar('b.stl'));

    const incremental = snapshot();
    expect(incremental.all.map((m: any) => m.name)).toEqual(['a.stl', 'b.stl', 'd.stl', 'e.stl']);
    expect(incremental).toEqual(freshSnapshot());
  });

  it('ignores files a rebuild would not list', () => {
    seed('a.stl');
    modelIndex.buildIndex(tmp.root);
    fs.writeFileSync(path.join(tmp.root, 'notes.json'), JSON.stringify({ id: 'x', name: 'x' }));
    modelIndex.refresh(path.join(tmp.root, 'notes.json'));
    seed('.trash/b.stl');
    modelIndex.refresh(sidecar('.trash/b.stl'));
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('sync() picks up outside changes and re-reads only those files', async () => {
    seed('a.stl');
    seed('b.stl');
    seed('c.stl');
    seed('d.stl');
    modelIndex.buildIndex(tmp.root);

    seed('b.stl', { notes: 'edited outside the app' });
    seed('new/e.stl');
    fs.unlinkSync(sidecar('c.stl'));
    fs.unlinkSync(path.join(tmp.root, 'd.stl'));

    const stats = await modelIndex.sync(tmp.root);
    expect(stats.read).toBe(3); // b changed, e new, d lost its model file
    expect(stats.removed).toBe(1);
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('matches a full rebuild after any sequence of operations', async () => {
    let seedValue = 7;
    const random = (n: number) => {
      seedValue = (seedValue * 48271) % 2147483647;
      return seedValue % n;
    };
    const names = ['a.stl', 'b.stl', 'c.3mf', 'x/a.stl', 'x/b.stl', 'x/y/c.3mf', 'z/a.stl'];
    const ids = ['one', 'two', 'three']; // few on purpose, so ids collide
    modelIndex.buildIndex(tmp.root);

    for (let step = 0; step < 400; step++) {
      const rel = names[random(names.length)];
      const model = path.join(tmp.root, rel);
      const json = sidecar(rel);
      switch (random(6)) {
        case 0:
        case 1:
          seed(rel, {
            id: ids[random(ids.length)],
            notes: `step ${step}`,
            hidden: random(2) === 1,
            created: `2020-01-0${1 + random(5)}`,
          });
          break;
        case 2:
          if (fs.existsSync(json)) fs.unlinkSync(json);
          break;
        case 3:
          if (fs.existsSync(model)) fs.unlinkSync(model);
          break;
        case 4:
          if (fs.existsSync(json)) fs.writeFileSync(json, '{ broken');
          break;
        default:
          if (fs.existsSync(json)) fs.writeFileSync(model, 'solid back');
          break;
      }
      modelIndex.refresh(json);

      if (step % 20 === 19) {
        const incremental = snapshot();
        expect(incremental, `after step ${step}`).toEqual(freshSnapshot());
      }
    }
  });

  it('stays correct when files change while sync() is running', async () => {
    for (let i = 0; i < 300; i++) seed(`m/${String(i).padStart(3, '0')}.stl`);
    modelIndex.buildIndex(tmp.root);

    let changes = 0;
    const running = modelIndex.sync(tmp.root, {
      force: true,
      yieldNow: async () => {
        if (changes < 100) {
          const rel = `m/${String((changes * 7) % 300).padStart(3, '0')}.stl`;
          if (changes % 2) {
            seed(rel, { notes: `during ${changes}` });
          } else if (fs.existsSync(sidecar(rel))) {
            fs.unlinkSync(sidecar(rel));
          }
          modelIndex.refresh(sidecar(rel));
          changes++;
        }
      },
    });
    await running;

    expect(changes).toBe(100);
    expect(snapshot()).toEqual(freshSnapshot());
  });
});

describe('index cache', () => {
  beforeEach(() => {
    seed('a.stl', { tags: ['t'], printSettings: { layerHeight: '0.2', infill: '', nozzle: '' } });
    seed('b.3mf', { imageVersion: 2, parsedImages: ['abc.png'] });
    seed('sub/c.stl', { id: 'a.stl' }); // duplicate id
    writeJson(sidecar('orphan.stl'), { id: 'orphan', name: 'orphan' });
  });

  const load = () => {
    modelIndex.configureCache(cacheFile);
    return modelIndex.loadIndex(tmp.root);
  };

  it('starts from the cache without reading unchanged sidecars', async () => {
    await saveCacheFor();
    const before = snapshot();
    const stats = load();
    expect(stats).toMatchObject({ reused: 4, read: 0, removed: 0 });
    expect(snapshot()).toEqual(before);
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('re-reads only new and changed files and forgets removed ones', async () => {
    await saveCacheFor();
    seed('a.stl', { notes: 'a longer sidecar than before' });
    fs.unlinkSync(sidecar('sub/c.stl'));
    seed('d.stl');

    const stats = load();
    expect(stats).toMatchObject({ reused: 2, read: 2, removed: 1 });
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('notices a change that keeps the size (newer mtime)', async () => {
    await saveCacheFor();
    const file = sidecar('a.stl');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"a.stl"', '"z.stl"'));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(load().read).toBe(1);
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('notices a model file that disappeared or came back', async () => {
    await saveCacheFor();
    fs.unlinkSync(path.join(tmp.root, 'a.stl'));
    fs.writeFileSync(path.join(tmp.root, 'orphan.stl'), 'solid');
    load();
    expect(modelIndex.getAll().map((m: any) => m.id).sort()).toEqual(['a.stl', 'b.3mf', 'orphan']);
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('keeps reporting damaged sidecars', async () => {
    fs.writeFileSync(sidecar('a.stl'), '{ nope');
    await saveCacheFor();
    load();
    expect(modelIndex.getErrors().map((e: any) => e.path)).toEqual(['a-stl-munchie.json']);
  });

  it.each([
    ['not JSON', () => 'garbage {'],
    ['cut short', (good: string) => good.slice(0, Math.floor(good.length / 2))],
    ['empty', () => ''],
    ['null', () => 'null'],
    ['an unrelated document', () => '{"records": 5}'],
    ['a record of the wrong shape', (good: string) => {
      const doc = JSON.parse(good);
      doc.records[0] = [42, null];
      return JSON.stringify(doc);
    }],
    ['another cache version', (good: string) => JSON.stringify({ ...JSON.parse(good), version: 'old' })],
    ['another models folder', (good: string) => JSON.stringify({ ...JSON.parse(good), root: '/elsewhere' })],
  ])('rebuilds from disk when the cache is %s', async (_label, damage) => {
    await saveCacheFor();
    fs.writeFileSync(cacheFile, damage(fs.readFileSync(cacheFile, 'utf8')));
    const stats = load();
    expect(stats).toMatchObject({ reused: 0, read: 4 });
    expect(snapshot()).toEqual(freshSnapshot());
  });

  it('rebuilds when the cache is deleted or cannot be read', async () => {
    fs.mkdirSync(cacheFile); // reading a directory fails
    expect(load().read).toBe(4);
    await modelIndex.saveCache(); // cannot be written either: only a warning
    fs.rmdirSync(cacheFile);
    expect(load().read).toBe(4);
  });

  it('is written atomically and after incremental changes', async () => {
    await saveCacheFor();
    seed('d.stl');
    modelIndex.refresh(sidecar('d.stl'));
    await modelIndex.saveCache();
    expect(fs.readdirSync(cacheDir)).toEqual(['index-cache.json']);
    expect(load()).toMatchObject({ reused: 5, read: 0 });
  });

  it('is not written unless a cache file was configured', async () => {
    modelIndex.buildIndex(tmp.root);
    await modelIndex.saveCache();
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  });
});

describe('scale', () => {
  // MUNCHIE_SCALE_TEST=1 runs the 10k version; the default stays quick
  const count = process.env.MUNCHIE_SCALE_TEST ? 10000 : 1000;

  it(`loads ${count} models from the cache and updates one without a rescan`, async () => {
    for (let i = 0; i < count; i++) seed(`g${i % 50}/m${i}.stl`);
    await saveCacheFor();

    modelIndex.configureCache(cacheFile);
    const loading = performance.now();
    expect(modelIndex.loadIndex(tmp.root)).toMatchObject({ reused: count, read: 0 });
    expect(performance.now() - loading).toBeLessThan(1500);
    expect(modelIndex.getAll()).toHaveLength(count);

    seed('g1/extra.stl');
    const start = performance.now();
    modelIndex.refresh(sidecar('g1/extra.stl'));
    expect(performance.now() - start).toBeLessThan(100);
    expect(modelIndex.size()).toBe(count + 1);
  }, 120000);
});
