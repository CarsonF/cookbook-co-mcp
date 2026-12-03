import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const root = new URL('..', import.meta.url).pathname;

describe('state folder', () => {
  it('uses the home folder when it is writable', async () => {
    const { loadConfig } = await loadModule();
    const home = mkdtempSync(join(tmpdir(), 'cookbook-home-'));
    const config = loadConfig({ COOKBOOK_TOKEN: 'x' }, home);
    assert.equal(config.backupDir, join(home, '.local/state/cookbook-mcp/backups'));
  });

  it('falls back to the temp folder when the home folder is not writable', async () => {
    const { loadConfig } = await loadModule();
    const config = loadConfig({ COOKBOOK_TOKEN: 'x' }, '/proc/nope');
    assert.equal(config.backupDir, join(tmpdir(), 'cookbook-mcp/backups'));
  });

  it('uses COOKBOOK_STATE_DIR as given, without probing it', async () => {
    const { loadConfig } = await loadModule();
    const env = { COOKBOOK_TOKEN: 'x', COOKBOOK_STATE_DIR: '/data/cookbook' };
    const config = loadConfig(env, '/proc/nope');
    assert.equal(config.backupDir, '/data/cookbook/backups');
    assert.equal(config.exportDirs.at(-1), '/data/cookbook/exports');
  });

  it('keeps an explicit backup folder as given', async () => {
    const { loadConfig } = await loadModule();
    const env = { COOKBOOK_TOKEN: 'x', COOKBOOK_BACKUP_DIR: '/somewhere/else' };
    assert.equal(loadConfig(env, '/proc/nope').backupDir, '/somewhere/else');
  });
});

async function loadModule() {
  const { outputFiles } = await build({
    entryPoints: [join(root, 'src/server/config.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    packages: 'external',
  });
  const file = join(mkdtempSync(join(root, 'node_modules', '.config-test-')), 'bundle.mjs');
  writeFileSync(file, outputFiles[0].text);
  return (await import(file)) as { loadConfig: typeof import('../src/server/config.ts').loadConfig };
}
