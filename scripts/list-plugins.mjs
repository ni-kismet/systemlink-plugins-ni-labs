import { readdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

const repoRoot = process.cwd();
const pluginsRoot = path.join(repoRoot, 'plugins');
const inputFilter = (process.env.INPUT_PLUGIN || '').trim();
const tagFilter = (process.env.TAG_NAME || '').trim();
const changedSince = (process.env.CHANGED_SINCE || '').trim();
let changedPlugins;

if (changedSince) {
  if (!/^[0-9a-f]{40}$/.test(changedSince) || /^0+$/.test(changedSince)) {
    throw new Error('CHANGED_SINCE must be an existing 40-character commit SHA.');
  }
  const changedPaths = execFileSync('git', [
    'diff', '--name-only', '-z', '--no-renames', changedSince, 'HEAD', '--', 'plugins/'
  ], { encoding: 'utf8' });
  changedPlugins = new Set(changedPaths.split('\0').map((file) => file.split('/')[1]));
}

const entries = await readdir(pluginsRoot, { withFileTypes: true });
const plugins = [];

for (const entry of entries) {
  if (!entry.isDirectory()) {
    continue;
  }
  if (changedPlugins && !changedPlugins.has(entry.name)) {
    continue;
  }

  const pluginDir = path.join(pluginsRoot, entry.name);
  const configPath = path.join(pluginDir, 'nipkg.config.json');
  let config;
  try {
    config = JSON.parse(await readFile(configPath, 'utf8'));
  } catch (error) {
    if (!changedPlugins || error.code === 'ENOENT') {
      continue;
    }
    throw error;
  }

  if (changedPlugins) {
    if (typeof config.package !== 'string' || !config.package ||
        typeof config.version !== 'string' || !config.version) {
      throw new Error(`${configPath} must specify a package and version.`);
    }
    const configGitPath = `plugins/${entry.name}/nipkg.config.json`;
    const previousPath = execFileSync('git', ['ls-tree', '--name-only', changedSince, '--', configGitPath], {
      encoding: 'utf8'
    }).trim();
    if (previousPath) {
      const previous = JSON.parse(execFileSync('git', ['show', `${changedSince}:${configGitPath}`], {
        encoding: 'utf8'
      }));
      if (previous.version === config.version) {
        throw new Error(`${entry.name} changed without a version update in nipkg.config.json.`);
      }
    }
  }

  const tag = `${config.package}-v${config.version}`;
  plugins.push({
    name: entry.name,
    path: `plugins/${entry.name}`,
    package: config.package,
    version: config.version,
    displayName: config.displayName,
    tag
  });
}

const filtered = plugins.filter((plugin) => {
  if (inputFilter) {
    return plugin.name === inputFilter || plugin.package === inputFilter;
  }
  if (tagFilter) {
    return plugin.tag === tagFilter;
  }
  return true;
});

process.stdout.write(JSON.stringify(filtered));
