import {
    JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS,
} from "./env.config.js";

export const jwtPolicy = { algorithm: "HS256", issuer: "sauth", audience: "sauth-client" };
export const jwtConfig = {
    access: { secret: JWT_ACCESS_SECRET, expiresIn: ACCESS_TTL_SECONDS },
    refresh: { secret: JWT_REFRESH_SECRET, expiresIn: REFRESH_TTL_SECONDS },
};
