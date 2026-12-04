'use strict';

const path = require('path');

const version = process.env.APP_VERSION || 'after';
if (version !== 'before' && version !== 'after') {
  throw new Error(`APP_VERSION must be "before" or "after", got "${version}"`);
}

const root = path.join(__dirname, '..', version);
const load = (relativePath) => require(path.join(root, relativePath));
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

module.exports = { version, root, load, tick, deferred };
