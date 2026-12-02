import { Hono, type Context } from "hono";
import type { AppEnv } from "../../lib/types.js";
import { requireAdmin } from "../../middlewares/role.middleware.js";
import { isAdminRole } from "../../lib/roles.js";
import { sanitizeContentBlocksInPlace } from "../../lib/asset-path.js";
import { createBlogSchema, updateBlogSchema } from "../blog/blog.validation.js";
import {
  createCaseStudySchema,
  updateCaseStudySchema,
} from "../case-study/case-study.validation.js";
import { createProjectSchema, updateProjectSchema } from "../project/project.validation.js";
import {
  adminContent,
  ContentError,
  legacyLocale,
  localeOf,
  localizedFields,
  materialize,
  models,
  pick,
  publicContent,
  saveContent,
  sharedFields,
  syncContent,
} from "./content.service.js";
import { translationRoutes } from "./translation.routes.js";
import {
  FeaturedError,
  featuredSettings,
  isFeaturedFor,
  updateFeaturedLimits,
  withFeaturedWrite,
} from "./featured.service.js";

const schemas: any = {
  blogs: [createBlogSchema, updateBlogSchema],
  "case-studies": [createCaseStudySchema, updateCaseStudySchema],
  projects: [createProjectSchema, updateProjectSchema],
};
export const contentRoutes = new Hono<AppEnv>();
const run = (handler: (c: Context<AppEnv>) => Promise<Response>) => async (c: Context<AppEnv>) => {
  try {
    return await handler(c);
  } catch (e: any) {
    const status =
      e instanceof ContentError || e instanceof FeaturedError
        ? e.status
        : e.code === 11000
          ? 409
          : e.name === "CastError"
            ? 404
            : 400;
    return c.json(
      {
        success: false,
        ...(e instanceof FeaturedError
          ? { code: e.code, limit: e.limit, count: e.count, locale: e.locale, kind: e.kind }
          : {}),
        message:
          e.code === 11000 ? "This slug is already used" : e.message || "Content request failed",
      },
      status as any,
    );
  }
};
const assertAdmin = (c: Context<AppEnv>) => {
  if (!c.get("session") || !isAdminRole(c.get("user")?.role))
    throw new ContentError("Unauthorized", 401);
};
const find = async (kind: string, id: string) => {
  if (!models[kind]!) throw new ContentError("Unknown content type", 404);
  const record = await models[kind]!.findById(id).lean();
  if (!record) throw new ContentError("Content not found", 404);
  return record;
};

contentRoutes.get(
  "/content/featured-settings",
  run(async (c) => {
    if (c.req.query("admin") === "true") {
      assertAdmin(c);
      c.header("Cache-Control", "private, no-store");
      return c.json({ success: true, data: await featuredSettings(models) });
    }
    const locale = localeOf(c.req.query("locale"));
    c.header("Cache-Control", "no-cache");
    return c.json({ success: true, data: { limits: (await featuredSettings()).limits[locale] } });
  }),
);
contentRoutes.put(
  "/content/featured-settings",
  requireAdmin,
  run(async (c) => {
    const body = await c.req.json();
    return c.json({
      success: true,
      data: await updateFeaturedLimits(models, body.limits, body.expectedVersion),
    });
  }),
);
contentRoutes.route("/content", translationRoutes);
contentRoutes.get(
  "/content/:kind/:id",
  requireAdmin,
  run(async (c) => {
    const kind = c.req.param("kind")!;
    const id = c.req.param("id")!;
    const record = await find(kind, id);
    return c.json({
      success: true,
      data: adminContent(record, kind, localeOf(c.req.query("locale"), "bn")),
    });
  }),
);
contentRoutes.post(
  "/content/:kind/:id/:locale/publish",
  requireAdmin,
  run(async (c) => {
    const kind = c.req.param("kind")!;
    const id = c.req.param("id")!;
    const locale = localeOf(c.req.param("locale"));
    const record = materialize(await find(kind, id), kind);
    const body = await c.req.json();
    const draft = record.contentLocales[locale]?.draft;
    if (!draft) throw new ContentError("No draft to publish");
    return c.json({
      success: true,
      data: await saveContent(
        kind,
        id,
        {
          ...draft,
          expectedRevision: body.expectedRevision,
          expectedSourceRevision: body.expectedSourceRevision,
        },
        locale,
        true,
        draft,
      ),
    });
  }),
);
contentRoutes.post(
  "/content/:kind/:id/:locale/independent",
  requireAdmin,
  run(async (c) => {
    const kind = c.req.param("kind")!;
    const id = c.req.param("id")!;
    const locale = localeOf(c.req.param("locale"));
    const record = materialize(await find(kind, id), kind);
    const body = await c.req.json();
    const draft = record.contentLocales[locale]?.draft;
    if (!draft) throw new ContentError("No draft in this language");
    return c.json({
      success: true,
      data: await saveContent(
        kind,
        id,
        {
          expectedRevision: body.expectedRevision,
          contentMode: "independent",
        },
        locale,
        false,
        draft,
      ),
    });
  }),
);
contentRoutes.post(
  "/content/:kind/:id/:locale/unpublish",
  requireAdmin,
  run(async (c) => {
    const kind = c.req.param("kind")!;
    const id = c.req.param("id")!;
    const locale = localeOf(c.req.param("locale"));
    const record = materialize(await find(kind, id), kind);
    const body = await c.req.json();
    if (body.expectedRevision !== record.contentLocales[locale]?.revision)
      throw new ContentError("Draft changed. Reload before unpublishing.", 409);
    const saved = await models[kind]!.findOneAndUpdate(
      { _id: id, __v: record.__v ?? 0 },
      {
        $unset: {
          [`contentLocales.${locale}.published`]: 1,
          [`contentLocales.${locale}.publishedRevision`]: 1,
        },
        $inc: { __v: 1 },
      },
      { returnDocument: "after" },
    ).lean();
    if (!saved) throw new ContentError("Content changed. Reload before unpublishing.", 409);
    return c.json({ success: true, data: adminContent(saved, kind, locale) });
  }),
);
contentRoutes.post(
  "/content/:kind/:id/:locale/sync",
  requireAdmin,
  run(async (c) => {
    const kind = c.req.param("kind")!;
    const id = c.req.param("id")!;
    const locale = localeOf(c.req.param("locale"));
    await find(kind, id);
    const { stage } = await c.req.json();
    if (stage !== "draft" && stage !== "published") throw new ContentError("Invalid export stage");
    await syncContent(kind, id, locale, stage);
    return c.json({ success: true, data: adminContent(await find(kind, id), kind, locale) });
  }),
);

for (const kind of Object.keys(models)) {
  contentRoutes.get(
    `/${kind}/categories`,
    run(async (c) => {
      const locale = localeOf(c.req.query("locale"));
      const rows = (await models[kind]!.find({}).lean())
        .map((row) => publicContent(row, kind, locale))
        .filter(Boolean);
      return c.json({
        success: true,
        data: [...new Set(rows.map((row) => row.category).filter(Boolean))],
      });
    }),
  );
  if (kind === "projects")
    contentRoutes.get(
      "/projects/featured",
      run(async (c) => {
        const locale = localeOf(c.req.query("locale"));
        const data = (await models.projects!.find({}).sort({ sortOrder: 1 }).lean())
          .map((row) => publicContent(row, kind, locale))
          .filter((row) => row && row.featured);
        return c.json({ success: true, data });
      }),
    );
  contentRoutes.get(
    `/${kind}`,
    run(async (c) => {
      const admin = c.req.query("admin") === "true";
      if (admin) assertAdmin(c);
      const locale = localeOf(c.req.query("locale"), admin ? "bn" : "en");
      let data = (
        await models[kind]!.find({})
          .sort(kind === "blogs" ? { createdAt: -1 } : { sortOrder: 1, createdAt: -1 })
          .lean()
      )
        .map((row) =>
          admin ? adminContent(row, kind, locale, true) : publicContent(row, kind, locale),
        )
        .filter(Boolean);
      const query = c.req.query();
      for (const field of ["category", "industry", "projectSlug", "status"])
        if (query[field] && query[field]!.toLowerCase() !== "all")
          data = data.filter(
            (row) => String(row[field] || "").toLowerCase() === query[field]!.toLowerCase(),
          );
      if (query.featured === "true" || query.featured === "false")
        data = data.filter((row) => !!row.featured === (query.featured === "true"));
      if (admin && (query.published === "true" || query.published === "false"))
        data = data.filter((row) => row.isPublished === (query.published === "true"));
      if (query.search) {
        const term = query.search.toLocaleLowerCase();
        data = data.filter((row) =>
          [row.title, row.excerpt, row.description, ...(row.tags || []), ...(row.stack || [])]
            .join(" ")
            .toLocaleLowerCase()
            .includes(term),
        );
      }
      const total = data.length;
      const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
      const limit = Math.min(
        100,
        Math.max(1, Math.trunc(Number(query.limit)) || (kind === "projects" ? 100 : 20)),
      );
      data = data.slice((page - 1) * limit, page * limit);
      if (query.includeContent !== "true" && kind === "blogs")
        data = data.map(({ content: _content, fullContent: _full, ...rest }) => rest);
      if (admin) c.header("Cache-Control", "private, no-store");
      else c.header("Cache-Control", "no-cache");
      return c.json({
        success: true,
        data,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      });
    }),
  );
  contentRoutes.get(
    `/${kind}/id/:id`,
    requireAdmin,
    run(async (c) => {
      const record = await find(kind, c.req.param("id")!);
      c.header("Cache-Control", "private, no-store");
      return c.json({
        success: true,
        data: adminContent(record, kind, localeOf(c.req.query("locale"), legacyLocale(record))),
      });
    }),
  );
  contentRoutes.get(
    `/${kind}/:slug`,
    run(async (c) => {
      const admin = c.req.query("admin") === "true";
      if (admin) assertAdmin(c);
      const record = await models[kind]!.findOne({ slug: c.req.param("slug") }).lean();
      if (!record) throw new ContentError("Content not found", 404);
      const locale = localeOf(c.req.query("locale"));
      const data = admin
        ? adminContent(record, kind, locale)
        : publicContent(record, kind, locale, true);
      if (!data) throw new ContentError("Content not found", 404);
      c.header("Cache-Control", admin ? "private, no-store" : "no-cache");
      return c.json(
        kind === "projects" ? { ...data, success: true, data } : { success: true, data },
      );
    }),
  );
  const write = (create: boolean) =>
    run(async (c) => {
      const body = await c.req.json();
      if (JSON.stringify(body).length > 1_000_000) throw new ContentError("Content is too large");
      const parsed = schemas[kind][create ? 0 : 1].safeParse(body);
      if (!parsed.success)
        throw new ContentError(
          parsed.error.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; "),
        );
      if (
        !create &&
        !localizedFields.some((key) => body[key] !== undefined) &&
        body.isPublished === undefined
      ) {
        const locale = localeOf(body.locale, "bn");
        const updated = await withFeaturedWrite(
          models[kind]!,
          kind,
          locale,
          parsed.data.featured,
          c.req.param("id"),
          async (session) => {
            const record: any = await models[kind]!.findById(c.req.param("id")!)
              .session(session || null)
              .lean();
            if (!record) throw new ContentError("Content not found", 404);
            const updates: any = pick(parsed.data, sharedFields);
            if (parsed.data.featured !== undefined)
              updates.featuredLocales = {
                ...record.featuredLocales,
                [locale]: parsed.data.featured,
              };
            return models[kind]!.findOneAndUpdate(
              { _id: record._id, __v: record.__v ?? 0 },
              { $set: updates, $inc: { __v: 1 } },
              { returnDocument: "after", session },
            ).lean();
          },
        );
        if (!updated) throw new ContentError("Content changed. Retry the metadata update.", 409);
        return c.json({
          success: true,
          data: adminContent(updated, kind, localeOf(body.locale, "bn"), true),
        });
      }
      if (body.content !== undefined) sanitizeContentBlocksInPlace(body.content);
      const data = await saveContent(
        kind,
        create ? undefined : c.req.param("id"),
        body,
        localeOf(body.locale, "bn"),
        body.isPublished === true,
        parsed.data,
      );
      return c.json({ success: true, data }, create ? 201 : 200);
    });
  contentRoutes.post(`/${kind}`, requireAdmin, write(true));
  contentRoutes.put(`/${kind}/:id`, requireAdmin, write(false));
  contentRoutes.patch(`/${kind}/:id`, requireAdmin, write(false));
  contentRoutes.delete(
    `/${kind}/:id`,
    requireAdmin,
    run(async (c) => {
      const deleted = await models[kind]!.findByIdAndDelete(c.req.param("id"));
      if (!deleted) throw new ContentError("Content not found", 404);
      return c.json({ success: true });
    }),
  );
}
