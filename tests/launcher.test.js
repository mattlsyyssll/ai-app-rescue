'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { plan, SETS } = require('../scripts/run.js');

describe('Test launcher (works the same on macOS, Linux and Windows)', () => {
  it('passes APP_VERSION to the test process and keeps other settings', () => {
    const chosen = plan(['before', 'core'], { KEEP: 'yes', APP_VERSION: 'after' });
    assert.equal(chosen.env.APP_VERSION, 'before');
    assert.equal(chosen.env.KEEP, 'yes');
    assert.equal(plan(['after', 'hardening'], {}).env.APP_VERSION, 'after');
    assert.deepEqual(plan(['after', 'hardening'], {}).args.slice(2), SETS.hardening);
  });

  it('rejects an unknown version or set', () => {
    assert.throws(() => plan(['middle', 'core']), /before.*after/);
    assert.throws(() => plan(['after', 'all']), /core.*hardening/);
  });

  it('exits with an error message when started with a wrong version', () => {
    const script = path.join(__dirname, '..', 'scripts', 'run.js');
    const bad = spawnSync(process.execPath, [script, 'nope', 'core'], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /must be "before" or "after"/);
  });
});
