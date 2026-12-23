// Everything the tests write to the temp folder goes in one folder per run,
// removed afterwards.
import fs from 'fs';
import os from 'os';
import path from 'path';

export default function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmm-run-'));
  Object.assign(process.env, { TMPDIR: dir, TEMP: dir, TMP: dir });
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
