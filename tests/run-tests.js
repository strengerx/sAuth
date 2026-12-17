import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

// Use isolated Redis keys; never touch production session data.
process.env.DOTENV_CONFIG_QUIET = "true";
process.env.NODE_ENV = "test";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/sauth-test";
process.env.JWT_ACCESS_SECRET = "test-access-secret-only-for-regression";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-only-for-regression";
process.env.REDIS_URL = process.env.TEST_REDIS_URL || "redis://127.0.0.1:6379";
process.env.REDIS_KEY_PREFIX = `sauth-test:${randomUUID()}`;
process.env.TRUST_PROXY_HOPS = "0";
process.env.ACCESS_TTL_SECONDS = "900";
process.env.REFRESH_TTL_SECONDS = "604800";
process.env.RATE_LIMIT_WINDOW_MS = "900000";
process.env.AUTH_RATE_LIMIT_MAX = "5";
process.env.LOGIN_RATE_LIMIT_MAX = "3";

const { connectRedis, closeRedis, redis } = await import("../src/configs/redis.config.js");
const { createSession, rotateSession, isSessionActive, revokeSession } = await import("../src/services/tokenSession.service.js");
const makeAccessToken = async (userId, email) => {
    const { signToken } = await import("../src/tokens/jwt.js");
    const session = await createSession(userId);
    return signToken({ payload: { id: userId, email, sid: session.sessionId } });
};

const projectRoot = process.cwd();

const envConfigUrl = pathToFileURL(path.join(projectRoot, "src/configs/env.config.js")).href;
const jwtUrl = pathToFileURL(path.join(projectRoot, "src/tokens/jwt.js")).href;
const mongooseConfigUrl = pathToFileURL(path.join(projectRoot, "src/configs/mongoose.config.js")).href;
const appUrl = pathToFileURL(path.join(projectRoot, "src/app.js")).href;
const userModelUrl = pathToFileURL(path.join(projectRoot, "src/models/User.js")).href;

const tests = [];

const test = (name, run) => {
    tests.push({ name, run });
};

const importFresh = async (moduleUrl, label) => {
    return import(`${moduleUrl}?test=${label}-${Date.now()}-${Math.random()}`);
};

const withEnv = async (overrides, run) => {
    const originalValues = new Map();

    for (const [key, value] of Object.entries(overrides)) {
        originalValues.set(key, process.env[key]);

        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }

    try {
        return await run();
    } finally {
        for (const [key, value] of originalValues.entries()) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    }
};

const withPatchedMethods = async (target, patches, run) => {
    const originals = new Map();

    for (const [key, value] of Object.entries(patches)) {
        originals.set(key, target[key]);
        target[key] = value;
    }

    try {
        return await run();
    } finally {
        for (const [key, value] of originals.entries()) {
            target[key] = value;
        }
    }
};

const startServer = async (app) => {
    return await new Promise((resolve, reject) => {
        const server = app.listen(0, () => {
            const address = server.address();

            resolve({
                baseUrl: `http://127.0.0.1:${address.port}`,
                close: () => {
                    return new Promise((closeResolve, closeReject) => {
                        server.close((error) => {
                            if (error) {
                                closeReject(error);
                                return;
                            }

                            closeResolve();
                        });
                    });
                }
            });
        });

        server.on("error", reject);
    });
};

test("env config fails fast when required secrets are missing", async () => {
    await withEnv(
        {
            MONGODB_URI: "mongodb://localhost:27017/sauth",
            JWT_ACCESS_SECRET: "",
            JWT_REFRESH_SECRET: "",
            DATABASE: "",
        },
        async () => {
            await assert.rejects(
                importFresh(envConfigUrl, "missing-secrets"),
                /Missing required environment variables: JWT_ACCESS_SECRET, JWT_REFRESH_SECRET/
            );
        }
    );
});

test("signToken throws an operational AppError for invalid token types", async () => {
    await withEnv(
        {
            MONGODB_URI: "mongodb://localhost:27017/sauth",
            JWT_ACCESS_SECRET: "test-access-secret",
            JWT_REFRESH_SECRET: "test-refresh-secret",
        },
        async () => {
            const { signToken } = await importFresh(jwtUrl, "jwt-invalid-type");

            assert.throws(
                () => signToken({ payload: { id: "user-1" }, type: "session" }),
                (error) => {
                    assert.equal(error.name, "AppError");
                    assert.equal(error.statusCode, 401);
                    assert.equal(error.code, "ERR_UNAUTHORIZED");
                    return true;
                }
            );
        }
    );
});

test("verifyToken returns decoded claims for a valid token", async () => {
    const { signToken, verifyToken } = await importFresh(jwtUrl, "jwt-valid-token");
    const token = signToken({ payload: { id: "user-1", email: "user@example.com" } });
    const decoded = verifyToken({ token });

    assert.equal(decoded.id, "user-1");
    assert.equal(decoded.email, "user@example.com");
});

test("verifyToken leaves JWT library errors intact for centralized handling", async () => {
    const { verifyToken } = await importFresh(jwtUrl, "jwt-invalid-token");

    assert.throws(
        () => verifyToken({ token: "not-a-jwt" }),
        (error) => error.name === "JsonWebTokenError"
    );
});

test("GET /users/me returns the authenticated user's profile", async () => {
    const { default: app } = await importFresh(appUrl, "user-route-me");
    const { default: User } = await import(userModelUrl);

    const userRecord = {
        _id: "user-1",
        name: "Jane Doe",
        email: "jane@example.com",
        createdAt: "2026-04-09T00:00:00.000Z",
        updatedAt: "2026-04-09T01:00:00.000Z",
    };

    let requestedId = null;

    await withPatchedMethods(
        User,
        {
            findById: (id) => ({
                select: () => ({
                    lean: async () => {
                        requestedId = id;
                        return id === userRecord._id ? userRecord : null;
                    }
                })
            })
        },
        async () => {
            const server = await startServer(app);
            const token = await makeAccessToken(userRecord._id, userRecord.email);

            try {
                const response = await fetch(`${server.baseUrl}/users/me`, {
                    headers: {
                        authorization: `Bearer ${token}`
                    }
                });
                const body = await response.json();

                assert.equal(response.status, 200);
                assert.equal(requestedId, userRecord._id);
                assert.deepEqual(body.data, {
                    id: userRecord._id,
                    name: userRecord.name,
                    email: userRecord.email,
                    createdAt: userRecord.createdAt,
                    updatedAt: userRecord.updatedAt,
                });
            } finally {
                await server.close();
            }
        }
    );
});

test("GET /users/:id blocks access to another user's profile", async () => {
    const { default: app } = await importFresh(appUrl, "user-route-forbidden");
    const { default: User } = await import(userModelUrl);

    let findByIdCalls = 0;

    await withPatchedMethods(
        User,
        {
            findById: () => {
                findByIdCalls += 1;
                return {
                    select: () => ({
                        lean: async () => null
                    })
                };
            }
        },
        async () => {
            const server = await startServer(app);
            const token = await makeAccessToken("user-1", "jane@example.com");

            try {
                const response = await fetch(`${server.baseUrl}/users/user-2`, {
                    headers: {
                        authorization: `Bearer ${token}`
                    }
                });
                const body = await response.json();

                assert.equal(response.status, 403);
                assert.equal(body.code, "ERR_FORBIDDEN");
                assert.equal(findByIdCalls, 0);
            } finally {
                await server.close();
            }
        }
    );
});

test("GET /users/:id returns 404 when the authenticated user does not exist", async () => {
    const { default: app } = await importFresh(appUrl, "user-route-not-found");
    const { default: User } = await import(userModelUrl);

    await withPatchedMethods(
        User,
        {
            findById: () => ({
                select: () => ({
                    lean: async () => null
                })
            })
        },
        async () => {
            const server = await startServer(app);
            const token = await makeAccessToken("user-1", "jane@example.com");

            try {
                const response = await fetch(`${server.baseUrl}/users/user-1`, {
                    headers: {
                        authorization: `Bearer ${token}`
                    }
                });
                const body = await response.json();

                assert.equal(response.status, 404);
                assert.equal(body.code, "ERR_NOT_FOUND");
            } finally {
                await server.close();
            }
        }
    );
});

test("buildMongoConnectionString appends DATABASE only when the URI has no database path", async () => {
    const { buildMongoConnectionString } = await importFresh(mongooseConfigUrl, "mongo-append-database");

    const connectionString = buildMongoConnectionString(
        "mongodb://localhost:27017/?retryWrites=true",
        "sauth"
    );

    assert.equal(connectionString, "mongodb://localhost:27017/sauth?retryWrites=true");
});

test("buildMongoConnectionString preserves URIs that already include a database name", async () => {
    const { buildMongoConnectionString } = await importFresh(mongooseConfigUrl, "mongo-preserve-database");

    const connectionString = buildMongoConnectionString(
        "mongodb://localhost:27017/existing-db?retryWrites=true",
        "sauth"
    );

    assert.equal(connectionString, "mongodb://localhost:27017/existing-db?retryWrites=true");
});


test("GET /health/live returns liveness data and request id header", async () => {
    const { default: app } = await importFresh(appUrl, "health-live");
    const server = await startServer(app);

    try {
        const response = await fetch(`${server.baseUrl}/health/live`);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.data.live, true);
        assert.ok(response.headers.get("x-request-id"));
    } finally {
        await server.close();
    }
});

test("GET /health/ready reflects dependency readiness", async () => {
    const { default: app } = await importFresh(appUrl, "health-ready");
    const server = await startServer(app);

    try {
        const response = await fetch(`${server.baseUrl}/health/ready`);
        const body = await response.json();

        assert.equal(response.status, 503);
        assert.equal(body.data.ready, false);
        assert.equal(body.data.dependencies.mongo.ready, false);
        assert.equal(body.data.dependencies.sessionStore.ready, true);
    } finally {
        await server.close();
    }
});

test("refresh session rotation revokes session on token reuse", async () => {
    const first = await createSession("user-1");
    const { sessionId } = first;
    const second = await rotateSession({ sessionId, userId: "user-1", tokenId: first.tokenId });

    assert.ok(first.tokenId);
    assert.ok(second.tokenId);
    assert.notEqual(first.tokenId, second.tokenId);

    await assert.rejects(
        rotateSession({ sessionId, userId: "user-1", tokenId: first.tokenId }),
        error => error.statusCode === 401,
    );
    assert.equal(await isSessionActive(sessionId, "user-1"), false);

});

test("concurrent refresh attempts have at most one winner and revoke the session", async () => {
    const first = await createSession("race-user");
    const args = { ...first, userId: "race-user" };
    const outcomes = await Promise.allSettled([rotateSession(args), rotateSession(args)]);
    assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter(x => x.status === "rejected").length, 1);
    assert.equal(await isSessionActive(first.sessionId, "race-user"), false);
});

test("sessions persist in Redis and expire; logout revokes access", async () => {
    const { signToken } = await import("../src/tokens/jwt.js");
    const { default: app } = await import("../src/app.js");
    const session = await createSession("logout-user");
    const key = `${process.env.REDIS_KEY_PREFIX}:session:${session.sessionId}`;
    const ttl = await redis.ttl(key);
    assert.ok(ttl > 0 && ttl <= 604800);
    await closeRedis();
    await connectRedis();
    assert.equal(await isSessionActive(session.sessionId, "logout-user"), true);
    const access = signToken({ payload: { id: "logout-user", sid: session.sessionId } });
    const refresh = signToken({ payload: { id: "logout-user", sid: session.sessionId, jti: session.tokenId }, type: "refresh" });
    const server = await startServer(app);
    try {
        const loggedOut = await fetch(`${server.baseUrl}/api/v1/auth/logout`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refreshToken: refresh }),
        });
        assert.equal(loggedOut.status, 200);
        assert.equal((await fetch(`${server.baseUrl}/protected`, {
            headers: { authorization: `Bearer ${access}` },
        })).status, 401);
    } finally { await server.close(); }
    const expiring = await createSession("expiry-user");
    await redis.pExpire(`${process.env.REDIS_KEY_PREFIX}:session:${expiring.sessionId}`, 1);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(await isSessionActive(expiring.sessionId, "expiry-user"), false);
    assert.equal(await revokeSession(expiring.sessionId), false);
});

test("JWT rejects wrong issuer, algorithm and token type", async () => {
    const { signToken, verifyToken } = await import("../src/tokens/jwt.js");
    const { default: jwt } = await import("jsonwebtoken");
    const key = process.env.JWT_ACCESS_SECRET;
    assert.throws(() => verifyToken({ token: jwt.sign({ id: "user", tokenType: "access" }, key,
        { algorithm: "HS384", issuer: "sauth", audience: "sauth-client", expiresIn: 60 }) }));
    assert.throws(() => verifyToken({ token: jwt.sign({ id: "user", tokenType: "access" }, key,
        { issuer: "other", audience: "sauth-client", expiresIn: 60 }) }));
    assert.throws(() => verifyToken({ token: signToken({ payload: { id: "user" }, type: "refresh" }) }));
});

test("login, refresh and stale refresh reuse over HTTP", async () => {
    const { default: app } = await import("../src/app.js");
    const { default: bcrypt } = await import("bcrypt");
    const { default: User } = await import("../src/models/User.js");
    const password = "test-only-password";
    const record = { _id: "login-user", name: "Test", email: "login@example.com",
        password: await bcrypt.hash(password, 4) };
    await withPatchedMethods(User, {
        findOne: () => ({ select: () => ({ lean: async () => record }) }),
        findById: () => ({ select: () => ({ lean: async () => record }) }),
    }, async () => {
        const server = await startServer(app);
        const post = (route, body) => fetch(`${server.baseUrl}/api/v1/auth/${route}`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        try {
            const login = await post("authenticate", { email: record.email, password });
            assert.equal(login.status, 200);
            const original = (await login.json()).data.tokens;
            const refresh = await post("refresh", { refreshToken: original.refresh });
            assert.equal(refresh.status, 200);
            const rotated = (await refresh.json()).data.tokens;
            assert.notEqual(rotated.refresh, original.refresh);
            assert.equal((await post("refresh", { refreshToken: original.refresh })).status, 401);
            assert.equal((await fetch(`${server.baseUrl}/api/v1/users/me`, {
                headers: { authorization: `Bearer ${rotated.access}` },
            })).status, 401);
        } finally { await server.close(); }
    });
});

test("OpenAPI describes versioned routes; rate limiter shares counters across aliases", async () => {
    const { default: app } = await import("../src/app.js");
    const server = await startServer(app);
    try {
        const spec = await (await fetch(`${server.baseUrl}/openapi.json`)).json();
        assert.ok(spec.paths["/api/v1/auth/refresh"]);
        // Invalid registration data still consumes the route/IP allowance.
        let response;
        for (let i = 0; i < 6; i++) {
            response = await fetch(`${server.baseUrl}${i % 2 ? "/auth" : "/api/v1/auth"}/register`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
            });
            assert.equal(response.status, i < 5 ? 400 : 429);
        }
        assert.ok(Number(response.headers.get("retry-after")) > 0);
        assert.equal(response.headers.get("x-ratelimit-remaining"), "0");
    } finally { await server.close(); }
});

test("Redis outage fails closed on protected routes and rate limits", async () => {
    const { default: app } = await import("../src/app.js");
    const access = await makeAccessToken("outage-user", "outage@example.com");
    const server = await startServer(app);
    await closeRedis();
    try {
        const protectedResponse = await fetch(`${server.baseUrl}/api/v1/users/me`, {
            headers: { authorization: `Bearer ${access}` },
        });
        assert.equal(protectedResponse.status, 503);
        assert.equal((await protectedResponse.json()).code, "ERR_SERVICE_UNAVAILABLE");
        const loginResponse = await fetch(`${server.baseUrl}/api/v1/auth/authenticate`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
        });
        assert.equal(loginResponse.status, 503);
        const ready = await (await fetch(`${server.baseUrl}/health/ready`)).json();
        assert.equal(ready.data.dependencies.redis.ready, false);
    } finally {
        await server.close();
        await connectRedis();
    }
});

try {
    await connectRedis();
} catch {
    console.error("Redis is required for tests. Start docker compose up -d redis or set TEST_REDIS_URL.");
    process.exit(1);
}

let passed = 0;

for (const { name, run } of tests) {
    try {
        await run();
        passed += 1;
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}

if (passed === tests.length) {
    console.log(`All ${passed} tests passed.`);
}

// Only clean this run's unique prefix. Never FLUSHDB.
try {
    for await (const keys of redis.scanIterator({ MATCH: `${process.env.REDIS_KEY_PREFIX}:*`, COUNT: 100 })) {
        if (keys.length) await redis.del(keys);
    }
} finally {
    await closeRedis();
}
