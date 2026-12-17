import { randomUUID } from "node:crypto";
import { unauthorized } from "../errors/httpErrors.js";
import { REDIS_KEY_PREFIX, REFRESH_TTL_SECONDS } from "../configs/env.config.js";
import { withRedis, getRedisReadiness } from "../configs/redis.config.js";

const keyFor = (sessionId) => `${REDIS_KEY_PREFIX}:session:${sessionId}`;

// Check the currently active token and advance it in one operation across all instances.
// Reuse revokes the entire session; no subsequent request can recreate this key.
const ROTATE = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local session = cjson.decode(raw)
if session.userId ~= ARGV[1] or session.tokenId ~= ARGV[2] then
    redis.call('DEL', KEYS[1])
    return -1
end
session.tokenId = ARGV[3]
redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ARGV[4])
return 1
`;

export const createSession = async (userId) => {
    const sessionId = randomUUID();
    const tokenId = randomUUID();
    const created = await withRedis(client => client.set(
        keyFor(sessionId), JSON.stringify({ userId: String(userId), tokenId }),
        { expiration: { type: "EX", value: REFRESH_TTL_SECONDS }, condition: "NX" },
    ));
    if (created !== "OK") throw unauthorized("Unable to create session");
    return { sessionId, tokenId };
};

export const rotateSession = async ({ sessionId, userId, tokenId }) => {
    const nextTokenId = randomUUID();
    const result = await withRedis(client => client.eval(ROTATE, {
        keys: [keyFor(sessionId)],
        arguments: [String(userId), String(tokenId), nextTokenId, String(REFRESH_TTL_SECONDS)],
    }));
    if (result === -1) throw unauthorized("Refresh token reuse detected");
    if (result !== 1) throw unauthorized("Refresh session is invalid or revoked");
    return { sessionId: String(sessionId), tokenId: nextTokenId };
};

export const isSessionActive = async (sessionId, userId) => {
    const raw = await withRedis(client => client.get(keyFor(sessionId)));
    if (!raw) return false;
    return JSON.parse(raw).userId === String(userId);
};

export const revokeSession = async (sessionId) =>
    (await withRedis(client => client.del(keyFor(sessionId)))) > 0;

export const isReady = async () => (await getRedisReadiness()).ready;
