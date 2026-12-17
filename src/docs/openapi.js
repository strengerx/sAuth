const json = (schema) => ({ "application/json": { schema } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const response = (description, schema = ref("Response")) => ({ description, content: json(schema) });
const errors = {
    400: response("Invalid request"),
    401: response("Invalid credentials or authentication token"),
    429: response("Rate limit exceeded"),
    503: response("Authentication store unavailable"),
};
const post = (summary, schema, successCode = 200) => ({
    summary,
    requestBody: { required: true, content: json(ref(schema)) },
    responses: { [successCode]: response("Success"), ...errors },
});
const user = (summary, parameters = []) => ({
    summary, parameters, security: [{ bearerAuth: [] }],
    responses: { 200: response("User profile"), 401: errors[401], 403: response("Forbidden"), 404: response("Not found"), 503: errors[503] },
});

export const openApi = {
    openapi: "3.0.3",
    info: { title: "sAuth API", version: "1.0.0" },
    paths: {
        "/health/live": { get: { summary: "Process liveness", responses: { 200: response("Live") } } },
        "/health/ready": { get: { summary: "MongoDB and Redis readiness", responses: { 200: response("Ready"), 503: response("Not ready") } } },
        "/openapi.json": { get: { summary: "API contract", responses: { 200: response("OpenAPI document", { type: "object" }) } } },
        "/api/v1/auth/register": { post: { ...post("Register", "Register", 201), responses: { ...post("Register", "Register", 201).responses, 409: response("Email already exists") } } },
        "/api/v1/auth/authenticate": { post: post("Authenticate", "Credentials") },
        "/api/v1/auth/refresh": { post: post("Rotate refresh token", "RefreshToken") },
        "/api/v1/auth/logout": { post: post("Revoke session", "RefreshToken") },
        "/api/v1/users/me": { get: user("Read current user") },
        "/api/v1/users/{id}": { get: user("Read own user profile", [{ name: "id", in: "path", required: true, schema: { type: "string" } }]) },
    },
    components: {
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
        schemas: {
            Response: {
                type: "object",
                properties: {
                    status: { type: "string" }, message: { type: "string" },
                    code: { type: "string", nullable: true }, data: { nullable: true },
                    errors: { type: "array", nullable: true, items: {} },
                    meta: { type: "object", additionalProperties: true },
                },
            },
            Credentials: {
                type: "object", required: ["email", "password"], additionalProperties: false,
                properties: { email: { type: "string", format: "email" }, password: { type: "string", format: "password", writeOnly: true } },
            },
            Register: {
                type: "object", required: ["name", "email", "password"], additionalProperties: false,
                properties: { name: { type: "string", minLength: 1, maxLength: 100 }, email: { type: "string", format: "email" }, password: { type: "string", minLength: 6, maxLength: 72, format: "password", writeOnly: true } },
            },
            RefreshToken: {
                type: "object", required: ["refreshToken"], additionalProperties: false,
                properties: { refreshToken: { type: "string", writeOnly: true } },
            },
        },
    },
};
