import { Hono } from "hono";
import type { AppEnv } from "../../lib/types.js";
import { requireAdmin } from "../../middlewares/role.middleware.js";
import { env } from "../../lib/env.js";
import { ContentError, localeOf, models, materialize, revisionOf } from "./content.service.js";
import {
  TranslationJob,
  advanceTranslation,
  jobView,
  startTranslation,
} from "./translation.service.js";

export const translationRoutes = new Hono<AppEnv>();
translationRoutes.use("*", requireAdmin);
translationRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
translationRoutes.onError((error, c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json(
    {
      success: false,
      message:
        error instanceof ContentError ? error.message : "Translation request failed. Try again.",
    },
    (error instanceof ContentError ? error.status : 500) as any,
  );
});
translationRoutes.get("/translation/config", (c) =>
  c.json({
    success: true,
    data: {
      configured: !!env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      provider: "gemini",
      freeTier: true,
    },
  }),
);
translationRoutes.post("/:kind/:id/translations", async (c) => {
  const kind = c.req.param("kind")!;
  const id = c.req.param("id")!;
  const body = await c.req.json();
  const job = await startTranslation(
    kind,
    id,
    localeOf(body.sourceLocale, "bn"),
    localeOf(body.targetLocale, "en"),
    body.expectedSourceRevision,
    body.expectedTargetRevision,
  );
  return c.json({ success: true, data: jobView(job) }, 201);
});
translationRoutes.get("/:kind/:id/translations", async (c) => {
  const kind = c.req.param("kind")!;
  const id = c.req.param("id")!;
  if (!models[kind]!) throw new ContentError("Unknown content type", 404);
  const row = await models[kind]!.findById(id).lean();
  if (!row) throw new ContentError("Content not found", 404);
  const sourceLocale = localeOf(c.req.query("sourceLocale"), "bn");
  const job = await TranslationJob.findOne({
    kind,
    contentId: id,
    ...(c.req.query("sourceLocale") ? { sourceLocale } : {}),
  })
    .sort({ createdAt: -1 })
    .lean();
  return c.json({
    success: true,
    data: job ? jobView(job) : null,
    sourceRevision: revisionOf(materialize(row, kind), sourceLocale),
  });
});
translationRoutes.post("/translations/:jobId/advance", async (c) =>
  c.json({ success: true, data: jobView(await advanceTranslation(c.req.param("jobId"))) }),
);
translationRoutes.post("/translations/:jobId/cancel", async (c) => {
  const job = await TranslationJob.findOneAndUpdate(
    { _id: c.req.param("jobId"), state: { $nin: ["completed", "finalizing"] } },
    { $set: { state: "cancelled", error: "" }, $unset: { lease: 1, key: 1 } },
    { returnDocument: "after" },
  ).lean();
  if (!job) throw new ContentError("Job is already completed or finalizing", 409);
  return c.json({ success: true, data: jobView(job) });
});
