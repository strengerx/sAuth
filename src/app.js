import express from "express";
import authRouter from "./routes/auth.routes.js";
import { notFound } from "./errors/httpErrors.js";
import { globalErrorHandler } from "./errors/errorHandler.js";
import { success } from "./responses/apiResponse.js";
import { authorize } from "./middlewares/authorize.js";
import userRouter from "./routes/user.routes.js";
import { getMongoReadiness } from "./configs/mongoose.config.js";
import { requestContext } from "./middlewares/requestContext.js";
import { getRedisReadiness } from "./configs/redis.config.js";
import { TRUST_PROXY_HOPS } from "./configs/env.config.js";
import { openApi } from "./docs/openapi.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", TRUST_PROXY_HOPS || false);

app.use(requestContext);

app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: true, limit: "10kb" }));

app.get("/", (req, res) => { return success(res, null, "application is running!"); });

app.get("/health/live", (req, res) => {
    return success(res, { live: true }, "service is live");
});

app.get("/health/ready", async (req, res) => {
    const mongo = getMongoReadiness();
    const redis = await getRedisReadiness();
    const ready = mongo.ready && redis.ready;

    return success(
        res,
        { ready, dependencies: { mongo: { ready: mongo.ready }, redis, sessionStore: redis } },
        ready ? "service is ready" : "service is not ready",
        ready ? 200 : 503
    );
});

app.get("/openapi.json", (req, res) => res.json(openApi));

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/users", authorize(), userRouter);

// Compatibility aliases for existing API clients.
app.use("/auth", authRouter);

app.get("/protected", authorize(), (req, res) => { return success(res, req.user, "authorized") });
app.use("/users", authorize(), userRouter);

app.use((req, res, next) => { next(notFound(`Cannot ${req.method} ${req.originalUrl}`)) });
app.use(globalErrorHandler);

export default app
