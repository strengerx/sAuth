import mongoose from "mongoose";
import app from "./src/app.js";
import { SERVER_PORT } from "./src/configs/env.config.js";
import connectMongoDB from "./src/configs/mongoose.config.js";
import { connectRedis, closeRedis } from "./src/configs/redis.config.js";
import { logError, logInfo } from "./src/utils/logger.js";

const closeDependencies = async () => {
    await Promise.allSettled([closeRedis(), mongoose.disconnect()]);
};

const startServer = async () => {
    let server;
    try {
        await connectMongoDB();
        await connectRedis();
        server = app.listen(SERVER_PORT, () => logInfo("server_started", { port: SERVER_PORT }));
        server.once("error", async () => {
            logError("startup_failed");
            await closeDependencies();
            process.exitCode = 1;
        });
        const shutdown = () => server.close(async () => {
            await closeDependencies();
        });
        process.once("SIGTERM", shutdown);
        process.once("SIGINT", shutdown);
    } catch {
        logError("startup_failed");
        await closeDependencies();
        process.exitCode = 1;
    }
};

startServer();
