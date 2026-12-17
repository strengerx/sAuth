import { createHash } from "node:crypto";
import { tooManyRequests } from "../errors/httpErrors.js";
import { withRedis } from "../configs/redis.config.js";
import {
    REDIS_KEY_PREFIX, AUTH_RATE_LIMIT_MAX, LOGIN_RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS,
} from "../configs/env.config.js";

const INCREMENT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 or redis.call('PTTL', KEYS[1]) < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return {count, redis.call('PTTL', KEYS[1])}
`;
const digest = (value) => createHash("sha256").update(value).digest("hex");

export const createRateLimiter = ({
    scope = "auth",
    windowMs = RATE_LIMIT_WINDOW_MS,
    max = AUTH_RATE_LIMIT_MAX,
    keyGenerator = (req) => req.ip,
    message = "Too many requests",
} = {}) => async (req, res, next) => {
    try {
        const key = `${REDIS_KEY_PREFIX}:rate:${scope}:${digest(String(keyGenerator(req)))}`;
        const [count, ttl] = await withRedis(client => client.eval(INCREMENT, {
            keys: [key],
            arguments: [String(windowMs)],
        }));
        const retryAfter = Math.max(1, Math.ceil(ttl / 1000));
        res.setHeader("x-ratelimit-limit", String(max));
        res.setHeader("x-ratelimit-remaining", String(Math.max(max - count, 0)));
        res.setHeader("x-ratelimit-reset", String(Math.ceil(Date.now() / 1000) + retryAfter));
        if (count > max) {
            res.setHeader("retry-after", String(retryAfter));
            return next(tooManyRequests(message));
        }
        return next();
    } catch (error) {
        return next(error);
    }
};

export const authRouteLimiter = createRateLimiter({
    scope: "route",
    message: "Too many authentication attempts",
    keyGenerator: req => `${req.ip}:${req.route.path}`,
});
export const authBruteForceLimiter = createRateLimiter({
    scope: "login",
    max: LOGIN_RATE_LIMIT_MAX,
    message: "Too many login attempts for this account",
    keyGenerator: req => `${req.ip}:${String(req.body?.email || "unknown").trim().toLowerCase()}`,
});
