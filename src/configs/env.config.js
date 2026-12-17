import dotenv from "dotenv";

dotenv.config({ quiet: true });

const requiredEnvKeys = [
    "MONGODB_URI",
    "JWT_ACCESS_SECRET",
    "JWT_REFRESH_SECRET",
];

const missingEnvKeys = requiredEnvKeys.filter((key) => {
    const value = process.env[key];
    return typeof value !== "string" || value.trim().length === 0;
});

if (missingEnvKeys.length > 0) {
    throw new Error(
        `Missing required environment variables: ${missingEnvKeys.join(", ")}`
    );
}

const parsePort = (value) => {
    const parsedPort = Number(value);

    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new Error(`Invalid PORT value "${value}". PORT must be an integer between 1 and 65535.`);
    }

    return parsedPort;
};

const readEnv = (key, { fallback, trim = true } = {}) => {
    const value = process.env[key];

    if (typeof value !== "string") {
        return fallback;
    }

    const normalizedValue = value.trim();

    if (normalizedValue.length === 0) {
        return fallback;
    }

    return trim ? normalizedValue : value;
};

export const NODE_ENV = readEnv("NODE_ENV", { fallback: "development" });
export const SERVER_PORT = parsePort(readEnv("PORT", { fallback: "3000" }));
export const MONGO_URI = readEnv("MONGODB_URI");
export const DATABASE = readEnv("DATABASE", { fallback: "" });
export const JWT_ACCESS_SECRET = readEnv("JWT_ACCESS_SECRET", { trim: false });
export const JWT_REFRESH_SECRET = readEnv("JWT_REFRESH_SECRET", { trim: false });

export const REDIS_URL = readEnv("REDIS_URL", { fallback: "redis://127.0.0.1:6379" });
try {
    if (!["redis:", "rediss:"].includes(new URL(REDIS_URL).protocol)) throw new Error();
} catch {
    throw new Error("REDIS_URL must be a valid redis:// or rediss:// URL");
}
export const REDIS_KEY_PREFIX = readEnv("REDIS_KEY_PREFIX", { fallback: "sauth" });

const positiveInteger = (key, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) => {
    const value = Number(readEnv(key, { fallback: String(fallback) }));
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(`${key} must be an integer between ${min} and ${max}`);
    }
    return value;
};

export const ACCESS_TTL_SECONDS = positiveInteger("ACCESS_TTL_SECONDS", 900);
export const REFRESH_TTL_SECONDS = positiveInteger("REFRESH_TTL_SECONDS", 604800);
export const REDIS_TIMEOUT_MS = positiveInteger("REDIS_TIMEOUT_MS", 3000, { max: 60000 });
export const TRUST_PROXY_HOPS = positiveInteger("TRUST_PROXY_HOPS", 0, { min: 0, max: 10 });
export const AUTH_RATE_LIMIT_MAX = positiveInteger("AUTH_RATE_LIMIT_MAX", 30);
export const LOGIN_RATE_LIMIT_MAX = positiveInteger("LOGIN_RATE_LIMIT_MAX", 10);
export const RATE_LIMIT_WINDOW_MS = positiveInteger("RATE_LIMIT_WINDOW_MS", 900000);
if (ACCESS_TTL_SECONDS >= REFRESH_TTL_SECONDS) {
    throw new Error("ACCESS_TTL_SECONDS must be shorter than REFRESH_TTL_SECONDS");
}
if (JWT_ACCESS_SECRET === JWT_REFRESH_SECRET) {
    throw new Error("Access and refresh token secrets must be distinct");
}
if (NODE_ENV === "production" && [JWT_ACCESS_SECRET, JWT_REFRESH_SECRET].some(s => s.length < 32 || s.startsWith("replace-with-"))) {
    throw new Error("Production JWT secrets must be non-placeholder values of at least 32 characters");
}
