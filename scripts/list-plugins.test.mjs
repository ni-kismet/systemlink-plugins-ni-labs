import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./list-plugins.mjs', import.meta.url));

test('discovers changed plugins and requires new versions', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plugin-discovery-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const config = (name, version) => {
    const pluginDir = path.join(dir, 'plugins', name);
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(path.join(pluginDir, 'nipkg.config.json'), JSON.stringify({
      package: name, version, displayName: name
    }));
  };
  const discover = (env = {}) => spawnSync(process.execPath, [script], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, INPUT_PLUGIN: '', TAG_NAME: '', CHANGED_SINCE: '', ...env }
  });

  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    config('one', '1.0.0');
    config('two', '1.0.0');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const before = git('rev-parse', 'HEAD');

    config('one', '1.1.0');
    config('three', '1.0.0');
    git('add', '.');
    git('commit', '-qm', 'update');
    const result = discover({ CHANGED_SINCE: before });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).map((plugin) => plugin.name).sort(), ['one', 'three']);
    assert.deepEqual(JSON.parse(discover({ TAG_NAME: 'two-v1.0.0' }).stdout).map((plugin) => plugin.name), ['two']);
    assert.deepEqual(JSON.parse(discover({ INPUT_PLUGIN: 'one' }).stdout).map((plugin) => plugin.name), ['one']);

    writeFileSync(path.join(dir, 'plugins', 'two', 'payload'), 'changed');
    git('add', '.');
    git('commit', '-qm', 'missing version');
    const failure = discover({ CHANGED_SINCE: before });
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /two changed without a version update/);
    assert.notEqual(discover({ CHANGED_SINCE: '0'.repeat(40) }).status, 0);

    rmSync(path.join(dir, 'plugins', 'two'), { recursive: true });
    git('add', '-A');
    git('commit', '-qm', 'delete plugin');
    const deleted = discover({ CHANGED_SINCE: before });
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.deepEqual(JSON.parse(deleted.stdout).map((plugin) => plugin.name).sort(), ['one', 'three']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
