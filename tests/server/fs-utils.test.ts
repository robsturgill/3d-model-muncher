import { describe, it, expect } from 'vitest';
import path from 'path';

const { isInside } = require('../../server-utils/fsUtils');

describe('isInside', () => {
  const root = path.parse(process.cwd()).root;

  it('accepts files under a models folder that is a drive root', () => {
    expect(isInside(root, path.join(root, 'sub', 'a-munchie.json'))).toBe(true);
  });

  it('refuses the folder itself, siblings and parents', () => {
    const models = path.join(root, 'data', 'models');
    expect(isInside(models, models)).toBe(false);
    expect(isInside(models, `${models}-old`)).toBe(false);
    expect(isInside(models, path.join(root, 'data'))).toBe(false);
    expect(isInside(models, path.join(models, '..name', 'a-munchie.json'))).toBe(true);
  });
});
