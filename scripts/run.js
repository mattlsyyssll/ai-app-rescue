'use strict';

// Runs the tests for one version. Works on macOS, Linux and Windows because it
// sets APP_VERSION itself instead of using the shell's VAR=value form.
// Usage: node scripts/run.js <before|after> <core|hardening>

const path = require('path');
const { spawnSync } = require('child_process');

const SETS = {
  core: ['tests/api.test.js', 'tests/secrets.test.js', 'tests/view.test.js'],
  hardening: ['tests/hardening.test.js', 'tests/launcher.test.js'],
};

function plan(argv, baseEnv = process.env) {
  const [version, set] = argv;
  if (version !== 'before' && version !== 'after') throw new Error(`First argument must be "before" or "after", got "${version}"`);
  if (!SETS[set]) throw new Error(`Second argument must be "core" or "hardening", got "${set}"`);
  return {
    command: process.execPath,
    args: ['--test', '--test-reporter=spec', ...SETS[set]],
    env: { ...baseEnv, APP_VERSION: version },
  };
}

if (require.main === module) {
  let chosen;
  try {
    chosen = plan(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const result = spawnSync(chosen.command, chosen.args, {
    cwd: path.join(__dirname, '..'),
    env: chosen.env,
    stdio: 'inherit',
  });
  process.exit(result.status === null ? 1 : result.status);
}

module.exports = { plan, SETS };
