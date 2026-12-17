import { createClient } from "redis";
import { REDIS_URL, REDIS_TIMEOUT_MS } from "./env.config.js";
import { serviceUnavailable } from "../errors/httpErrors.js";
import { logError } from "../utils/logger.js";

export const redis = createClient({
    url: REDIS_URL,
    disableOfflineQueue: true,
    socket: {
        connectTimeout: REDIS_TIMEOUT_MS,
        reconnectStrategy: (attempt) => Math.min(100 * (attempt + 1), 2000),
    },
});
redis.on("error", () => logError("redis_connection_error"));

export const connectRedis = async () => {
    if (redis.isReady) return;
    if (!redis.isOpen) {
        let timer;
        try {
            await Promise.race([
                redis.connect(),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(serviceUnavailable()), REDIS_TIMEOUT_MS);
                }),
            ]);
        } catch {
            if (redis.isOpen) redis.destroy();
            throw serviceUnavailable();
        } finally {
            clearTimeout(timer);
        }
    }
    if (!redis.isReady) throw serviceUnavailable();
};

export const closeRedis = async () => {
    if (redis.isOpen) redis.destroy();
};

// No in-process fallback: a missing or unresponsive store cannot authorize requests.
export const withRedis = async (operation) => {
    if (!redis.isReady) throw serviceUnavailable();
    let timer;
    try {
        return await Promise.race([
            operation(redis),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(serviceUnavailable()), REDIS_TIMEOUT_MS);
            }),
        ]);
    } catch {
        throw serviceUnavailable();
    } finally {
        clearTimeout(timer);
    }
};

export const getRedisReadiness = async () => {
    try {
        return { ready: await withRedis(client => client.ping()) === "PONG" };
    } catch {
        return { ready: false };
    }
};
