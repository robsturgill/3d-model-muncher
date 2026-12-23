// @vitest-environment node
import { it, expect, vi } from 'vitest';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { spawn } from 'child_process';
import { createTempModelsDir } from './helpers';

const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer();
  s.listen(0, () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); });
});

it('removes what a killed process left behind, and nothing else', async () => {
  const tmp = createTempModelsDir();
  const write = (rel: string) => {
    const file = path.join(tmp.root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
    return file;
  };
  const leftovers = [write('data/backups/.uploads/spooled'), write('data/index-cache.json.123.tmp')];
  const kept = [write('data/collections.json.bak'), write('data/backups/pre-restore-x/keep')];
  // Half-written sidecars and pictures, removed after the server starts
  const writes = [write('models/sub/a-munchie.json.tmp'), write('models/.munchie_media/abc.png.123.tmp')];
  const keptModels = [write('models/sub/a-munchie.json'), write('models/sub/notes.tmp')];

  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(await freePort()), NODE_ENV: 'production' };
  delete env.MUNCHIE_BACKUP_DIR;
  delete env.MUNCHIE_INDEX_CACHE;
  delete env.COLLECTIONS_FILE;
  delete env.VITEST_WORKER_ID;
  const server = spawn(process.execPath, [path.resolve('server.js')], { cwd: tmp.root, env });
  try {
    await new Promise<void>((resolve, reject) => {
      server.stdout.on('data', (chunk) => { if (String(chunk).includes('running on port')) resolve(); });
      server.on('exit', (code) => reject(new Error(`server exited ${code}`)));
    });
    for (const file of leftovers) expect(fs.existsSync(file), file).toBe(false);
    await vi.waitFor(() => expect(writes.filter((file) => fs.existsSync(file))).toEqual([]), { timeout: 5000 });
    for (const file of [...kept, ...keptModels]) expect(fs.existsSync(file), file).toBe(true);
  } finally {
    server.removeAllListeners('exit');
    const gone = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGKILL');
    await gone;
    tmp.cleanup();
  }
}, 30000);
