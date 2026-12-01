import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../lib/types.js";
import { requireAdmin } from "../../middlewares/role.middleware.js";
import { ContentError } from "../content/content.service.js";
import { cvDocumentSchema } from "./cv.schema.js";
import { CvModel, cvToMarkdown, cvView, saveCv, syncCv } from "./cv.service.js";

export const cvRoutes = new Hono<AppEnv>();
// Match only CV endpoints: a wildcard here would also guard sibling v1 modules.
for (const path of ["/cvs", "/cvs/*"])
  cvRoutes.use(path, async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    return requireAdmin(c, next);
  });
cvRoutes.onError((error, c) => {
  c.header("Cache-Control", "private, no-store");
  if (error instanceof z.ZodError)
    return c.json(
      {
        success: false,
        message: error.issues[0]?.message || "Invalid CV data",
        errors: error.flatten(),
      },
      400,
    );
  if (error instanceof ContentError)
    return c.json({ success: false, message: error.message }, error.status as 400);
  if (error instanceof SyntaxError)
    return c.json({ success: false, message: "Invalid request body" }, 400);
  return c.json({ success: false, message: "CV request failed. Try again." }, 500);
});
const idOf = (value: string) => {
  if (!/^[a-f\d]{24}$/i.test(value)) throw new ContentError("CV not found", 404);
  return value;
};
const find = async (id: string) => {
  const row = await CvModel.findById(idOf(id)).lean();
  if (!row) throw new ContentError("CV not found", 404);
  return row;
};
cvRoutes.get("/cvs", async (c) => {
  const rows = await CvModel.find(
    c.req.query("archived") === "true" ? {} : { archived: { $ne: true } },
  )
    .sort({ updatedAt: -1 })
    .lean();
  return c.json({ success: true, data: rows.map(cvView) });
});
cvRoutes.post("/cvs", async (c) =>
  c.json(
    { success: true, data: await saveCv(undefined, cvDocumentSchema.parse(await c.req.json())) },
    201,
  ),
);
cvRoutes.get("/cvs/:id", async (c) =>
  c.json({ success: true, data: cvView(await find(c.req.param("id"))) }),
);
cvRoutes.put("/cvs/:id", async (c) => {
  const id = idOf(c.req.param("id"));
  const body = await c.req.json();
  const expected = z.number().int().positive().parse(body.expectedRevision);
  return c.json({ success: true, data: await saveCv(id, cvDocumentSchema.parse(body), expected) });
});
cvRoutes.post("/cvs/:id/sync", async (c) =>
  c.json({ success: true, data: await syncCv(idOf(c.req.param("id"))) }),
);
cvRoutes.get("/cvs/:id/markdown", async (c) => {
  const row = cvView(await find(c.req.param("id")));
  c.header("Content-Type", "text/markdown; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="cv-${row.id}.md"`);
  return c.body(cvToMarkdown(row));
});
cvRoutes.post("/cvs/:id/duplicate", async (c) => {
  const row = cvView(await find(c.req.param("id")));
  const body = await c.req.json();
  const document = cvDocumentSchema.parse({
    ...row,
    name: body.name || `${row.name} - Copy`,
    focus: body.focus || row.focus,
  });
  return c.json({ success: true, data: await saveCv(undefined, document) }, 201);
});
for (const operation of ["archive", "restore"] as const)
  cvRoutes.post(`/cvs/:id/${operation}`, async (c) => {
    const id = idOf(c.req.param("id"));
    const expected = z
      .object({ expectedRevision: z.number().int().positive() })
      .parse(await c.req.json()).expectedRevision;
    const row = await CvModel.findOneAndUpdate(
      { _id: id, revision: expected },
      {
        $set: {
          archived: operation === "archive",
          sync: { status: "pending", revision: expected + 1 },
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" },
    ).lean();
    if (!row) {
      await find(id);
      throw new ContentError("This CV changed in another tab. Reload before saving.", 409);
    }
    return c.json({ success: true, data: cvView(row) });
  });
