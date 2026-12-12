// Builds the downloadable ZIP into output/: browser libraries, WebSDK and workers (from npm), Python dists, then package.py.
// Usage: PYTHON=/path/to/python node scripts/package.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cwd = fileURLToPath(new URL('../', import.meta.url));
for (const [command, args] of [
    ['npm', ['ci', '--prefix', 'browser']],
    ['npm', ['run', 'prepare:vendor', '--prefix', 'browser']],
    [process.env.PYTHON || 'python3', ['-m', 'build', '--no-isolation']],
    [process.env.PYTHON || 'python3', ['scripts/package.py']]
]) {
    const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
    if (result.error || result.status !== 0) process.exit(result.status || 1);
}
