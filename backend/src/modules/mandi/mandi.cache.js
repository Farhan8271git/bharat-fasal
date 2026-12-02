import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_DATA_DIRECTORY = path.resolve(
  currentDirectory,
  "../../../data"
);

const DEFAULT_CACHE_DURATION = 10 * 60 * 1000;

export const createMandiCache = ({
  dataDirectory = DEFAULT_DATA_DIRECTORY,
  cacheDuration = DEFAULT_CACHE_DURATION,
  now = Date.now,
} = {}) => {
  const cacheFilePath = path.join(dataDirectory, "mandi-cache.json");
  const historyFilePath = path.join(dataDirectory, "mandi-history.json");

  let memoryCache = null;
  let memoryCacheTime = 0;
  let cacheWriteQueue = Promise.resolve();

  const ensureDataDirectory = async () => {
    await fs.mkdir(dataDirectory, { recursive: true });
  };

  const readJsonFile = async (filePath, fallback = null) => {
    try {
      const content = await fs.readFile(filePath, "utf-8");
      return JSON.parse(content);
    } catch (error) {
      if (error.code === "ENOENT") {
        return fallback;
      }

      throw error;
    }
  };

  const writeJsonFile = async (filePath, data) => {
    await ensureDataDirectory();

    const temporaryPath = path.join(
      dataDirectory,
      `${path.basename(filePath)}.${randomUUID()}.tmp`
    );

    try {
      await fs.writeFile(
        temporaryPath,
        JSON.stringify(data, null, 2),
        {
          encoding: "utf-8",
          flag: "wx",
        }
      );

      await fs.rename(temporaryPath, filePath);
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }
  };

  const executeQueuedWrite = (operation) => {
    const writePromise = cacheWriteQueue.then(operation);

    cacheWriteQueue = writePromise.catch(() => {});

    return writePromise;
  };

  const getMemoryCache = () => {
    if (!memoryCache) {
      return null;
    }

    return {
      data: memoryCache,
      cachedAt: memoryCacheTime,
      isFresh: now() - memoryCacheTime < cacheDuration,
    };
  };

  const setMemoryCache = (data) => {
    memoryCache = data;
    memoryCacheTime = now();
  };

  const getFileCache = async () => {
    return readJsonFile(cacheFilePath);
  };

  const setFileCache = async (data) => {
    return executeQueuedWrite(() =>
      writeJsonFile(cacheFilePath, data)
    );
  };

  const getPriceHistory = async () => {
    const history = await readJsonFile(historyFilePath, {});

    if (
      !history ||
      typeof history !== "object" ||
      Array.isArray(history)
    ) {
      return {};
    }

    return history;
  };

  const updatePriceHistory = async (records) => {
    return executeQueuedWrite(async () => {
      const history = await getPriceHistory();

      for (const record of records) {
        const key =
          `${record.commodity}-${record.market}`.toLowerCase();

        const currentPrice = Number(record.modalPrice);

        if (!Number.isFinite(currentPrice)) {
          continue;
        }

        const previousEntry = history[key];

        const previousPrice = Number(
          previousEntry?.modalPrice || 0
        );

        const change =
          previousPrice > 0
            ? ((currentPrice - previousPrice) / previousPrice) * 100
            : null;

        record.previousModalPrice = previousPrice || null;
        record.change = change;

        record.type =
          change === null
            ? null
            : change > 0
              ? "up"
              : change < 0
                ? "down"
                : "same";

        history[key] = {
          modalPrice: currentPrice,
          updatedAt: new Date(now()).toISOString(),
        };
      }

      await writeJsonFile(historyFilePath, history);

      return records;
    });
  };

  return {
    getMemoryCache,
    setMemoryCache,
    getFileCache,
    setFileCache,
    getPriceHistory,
    updatePriceHistory,
  };
};

const productionCache = createMandiCache();

export const getMemoryCache = productionCache.getMemoryCache;
export const setMemoryCache = productionCache.setMemoryCache;
export const getFileCache = productionCache.getFileCache;
export const setFileCache = productionCache.setFileCache;
export const getPriceHistory = productionCache.getPriceHistory;
export const updatePriceHistory = productionCache.updatePriceHistory;