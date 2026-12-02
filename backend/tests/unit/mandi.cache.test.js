import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createMandiCache } from "../../src/modules/mandi/mandi.cache.js";

const createTemporaryCache = async (options = {}) => {
  const dataDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "bharat-fasal-mandi-")
  );

  const cache = createMandiCache({
    dataDirectory,
    ...options,
  });

  return {
    ...cache,
    dataDirectory,
    cleanup: () =>
      fs.rm(dataDirectory, {
        recursive: true,
        force: true,
      }),
  };
};

const createPriceRecord = (overrides = {}) => ({
  commodity: "Wheat",
  market: "Lucknow",
  modalPrice: 2500,
  ...overrides,
});

test("returns null when memory cache is not initialized", async () => {
  const cache = await createTemporaryCache();

  try {
    assert.equal(cache.getMemoryCache(), null);
  } finally {
    await cache.cleanup();
  }
});

test("stores and retrieves memory cache data", async () => {
  const cache = await createTemporaryCache();

  try {
    const data = {
      records: [createPriceRecord()],
    };

    cache.setMemoryCache(data);

    const result = cache.getMemoryCache();

    assert.deepEqual(result.data, data);
    assert.equal(result.isFresh, true);
    assert.equal(typeof result.cachedAt, "number");
  } finally {
    await cache.cleanup();
  }
});

test("identifies expired memory cache correctly", async () => {
  let currentTime = 1000;

  const cache = await createTemporaryCache({
    cacheDuration: 60000,
    now: () => currentTime,
  });

  try {
    cache.setMemoryCache({
      records: [createPriceRecord()],
    });

    assert.equal(cache.getMemoryCache().isFresh, true);

    currentTime += 60001;

    assert.equal(cache.getMemoryCache().isFresh, false);
  } finally {
    await cache.cleanup();
  }
});

test("writes and reads file cache correctly", async () => {
  const cache = await createTemporaryCache();

  try {
    const data = {
      total: 1,
      records: [createPriceRecord()],
    };

    await cache.setFileCache(data);

    const result = await cache.getFileCache();

    assert.deepEqual(result, data);
  } finally {
    await cache.cleanup();
  }
});

test("returns null when file cache does not exist", async () => {
  const cache = await createTemporaryCache();

  try {
    const result = await cache.getFileCache();

    assert.equal(result, null);
  } finally {
    await cache.cleanup();
  }
});

test("returns empty history when history file does not exist", async () => {
  const cache = await createTemporaryCache();

  try {
    const result = await cache.getPriceHistory();

    assert.deepEqual(result, {});
  } finally {
    await cache.cleanup();
  }
});

test("records initial price without previous price information", async () => {
  const cache = await createTemporaryCache();

  try {
    const records = [createPriceRecord()];

    await cache.updatePriceHistory(records);

    assert.equal(records[0].previousModalPrice, null);
    assert.equal(records[0].change, null);
    assert.equal(records[0].type, null);

    const history = await cache.getPriceHistory();

    assert.equal(history["wheat-lucknow"].modalPrice, 2500);
  } finally {
    await cache.cleanup();
  }
});

test("calculates positive price change correctly", async () => {
  const cache = await createTemporaryCache();

  try {
    await cache.updatePriceHistory([
      createPriceRecord({
        modalPrice: 2000,
      }),
    ]);

    const records = [
      createPriceRecord({
        modalPrice: 2500,
      }),
    ];

    await cache.updatePriceHistory(records);

    assert.equal(records[0].previousModalPrice, 2000);
    assert.equal(records[0].change, 25);
    assert.equal(records[0].type, "up");
  } finally {
    await cache.cleanup();
  }
});

test("calculates negative price change correctly", async () => {
  const cache = await createTemporaryCache();

  try {
    await cache.updatePriceHistory([
      createPriceRecord({
        modalPrice: 2500,
      }),
    ]);

    const records = [
      createPriceRecord({
        modalPrice: 2000,
      }),
    ];

    await cache.updatePriceHistory(records);

    assert.equal(records[0].previousModalPrice, 2500);
    assert.equal(records[0].change, -20);
    assert.equal(records[0].type, "down");
  } finally {
    await cache.cleanup();
  }
});

test("identifies unchanged prices correctly", async () => {
  const cache = await createTemporaryCache();

  try {
    await cache.updatePriceHistory([
      createPriceRecord({
        modalPrice: 2500,
      }),
    ]);

    const records = [
      createPriceRecord({
        modalPrice: 2500,
      }),
    ];

    await cache.updatePriceHistory(records);

    assert.equal(records[0].change, 0);
    assert.equal(records[0].type, "same");
  } finally {
    await cache.cleanup();
  }
});

test("ignores invalid prices without modifying price history", async () => {
  const cache = await createTemporaryCache();

  try {
    const records = [
      createPriceRecord({
        modalPrice: "invalid",
      }),
    ];

    await cache.updatePriceHistory(records);

    const history = await cache.getPriceHistory();

    assert.deepEqual(history, {});
    assert.equal(records[0].previousModalPrice, undefined);
  } finally {
    await cache.cleanup();
  }
});

test("preserves concurrent history updates", async () => {
  const cache = await createTemporaryCache();

  try {
    const updates = [
      createPriceRecord({
        commodity: "Wheat",
        market: "Lucknow",
        modalPrice: 2500,
      }),
      createPriceRecord({
        commodity: "Rice",
        market: "Kanpur",
        modalPrice: 3000,
      }),
      createPriceRecord({
        commodity: "Potato",
        market: "Agra",
        modalPrice: 1500,
      }),
      createPriceRecord({
        commodity: "Tomato",
        market: "Varanasi",
        modalPrice: 2000,
      }),
    ];

    await Promise.all(
      updates.map((record) =>
        cache.updatePriceHistory([record])
      )
    );

    const history = await cache.getPriceHistory();

    assert.equal(history["wheat-lucknow"].modalPrice, 2500);
    assert.equal(history["rice-kanpur"].modalPrice, 3000);
    assert.equal(history["potato-agra"].modalPrice, 1500);
    assert.equal(history["tomato-varanasi"].modalPrice, 2000);

    assert.equal(Object.keys(history).length, 4);
  } finally {
    await cache.cleanup();
  }
});

test("recovers write queue after a failed file operation", async () => {
  const dataDirectory = path.join(
    os.tmpdir(),
    `bharat-fasal-cache-${Date.now()}-${Math.random()}`
  );

  await fs.writeFile(dataDirectory, "blocking file");

  const cache = createMandiCache({
    dataDirectory,
  });

  try {
    await assert.rejects(
      () => cache.setFileCache({
        records: [],
      })
    );

    await fs.rm(dataDirectory, {
      force: true,
    });

    await cache.setFileCache({
      records: [createPriceRecord()],
    });

    const result = await cache.getFileCache();

    assert.equal(result.records.length, 1);
  } finally {
    await fs.rm(dataDirectory, {
      recursive: true,
      force: true,
    });
  }
});

test("rejects malformed JSON in price history", async () => {
  const cache = await createTemporaryCache();

  try {
    const historyPath = path.join(
      cache.dataDirectory,
      "mandi-history.json"
    );

    await fs.writeFile(historyPath, "{ invalid json", "utf-8");

    await assert.rejects(
      () => cache.getPriceHistory(),
      SyntaxError
    );
  } finally {
    await cache.cleanup();
  }
});

test("creates independent cache instances", async () => {
  const firstCache = await createTemporaryCache();
  const secondCache = await createTemporaryCache();

  try {
    firstCache.setMemoryCache({
      records: [createPriceRecord()],
    });

    assert.notEqual(firstCache.getMemoryCache(), null);
    assert.equal(secondCache.getMemoryCache(), null);
  } finally {
    await firstCache.cleanup();
    await secondCache.cleanup();
  }
});