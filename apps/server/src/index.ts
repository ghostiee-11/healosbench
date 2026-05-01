import { env } from "@test-evals/env/server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { runsRoutes } from "./routes/runs";

const app = new Hono();

app.use(logger());
app.use(
  "/*",
  cors({
    origin: env.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);

app.get("/", (c) => c.json({ name: "healosbench", status: "ok" }));
app.get("/healthz", (c) => c.text("ok"));

app.route("/api/v1/runs", runsRoutes);

const port = env.PORT;
console.log(`HEALOSBENCH server listening on :${port}`);

export default {
  port,
  fetch: app.fetch,
};
