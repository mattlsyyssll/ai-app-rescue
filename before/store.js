'use strict';

const tick = () => new Promise((resolve) => setImmediate(resolve));

// In-memory store with an async API, shaped like a real database client.
function createStore(seed = []) {
  const items = seed.map((invoice) => ({ ...invoice }));
  return {
    async all() {
      await tick();
      return items.map((invoice) => ({ ...invoice }));
    },
    async get(number) {
      await tick();
      const found = items.find((invoice) => invoice.number === number);
      return found ? { ...found } : null;
    },
    async add(invoice) {
      await tick();
      if (items.some((existing) => existing.number === invoice.number)) {
        const error = new Error('Invoice number already exists');
        error.code = 'DUPLICATE';
        throw error;
      }
      items.push({ ...invoice });
      return invoice;
    },
  };
}

module.exports = { createStore };
