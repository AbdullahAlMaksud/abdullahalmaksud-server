import assert from "node:assert/strict";
import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { Hono } from "hono";
import { loadRuntimeEnv } from "./runtime-env.js";
const database = `aam_featured_test_${Date.now()}`;
loadRuntimeEnv({ MONGODB_DB_NAME: database, GITHUB_TOKEN: "" });
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { contentRoutes } = await import("../src/modules/content/content.routes.js");
const { models } = await import("../src/modules/content/content.service.js");
const { materialize } = await import("../src/modules/content/content.service.js");
const { initializeFeaturedSelections } = await import("../src/modules/content/featured.service.js");
const app = new Hono<any>();
app.use("*", async (c, next) => {
  if (c.req.header("x-test-admin")) {
    c.set("user", { role: "admin" });
    c.set("session", { id: "fixture" });
  }
  await next();
});
app.route("/api/v1", contentRoutes);
async function request(path: string, method = "GET", body?: any, admin = true) {
  const response = await app.request("http://localhost/api/v1" + path, {
    method,
    headers: { "Content-Type": "application/json", ...(admin ? { "x-test-admin": "true" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, ...((await response.json()) as any) };
}
const checks: string[] = [];
const check = (value: unknown, label: string) => {
  assert.ok(value, label);
  checks.push(label);
};
await mongoose.connect(env.MONGODB_URI, { dbName: database });
try {
  const publicSettings = await request(
    "/content/featured-settings?locale=en",
    "GET",
    undefined,
    false,
  );
  check(
    publicSettings.status === 200 &&
      publicSettings.data.limits.projects === 4 &&
      publicSettings.data.limits["case-studies"] === 3 &&
      publicSettings.data.limits.blogs === 5,
    "Public homepage defaults are 4 projects, 3 case studies and 5 blogs",
  );
  check(
    !publicSettings.data.counts && !publicSettings.data.version,
    "Public settings do not expose draft selection counts",
  );
  check(
    (await request("/content/featured-settings?admin=true", "GET", undefined, false)).status ===
      401,
    "Anonymous visitors cannot inspect private selection counts",
  );
  for (const kind of ["projects", "case-studies", "blogs"] as const) {
    const limit = publicSettings.data.limits[kind];
    const ids: string[] = [];
    for (let i = 0; i < limit + 3; i++) {
      const created = await request(`/${kind}`, "POST", {
        title: `Featured ${i}`,
        slug: `featured-${kind}-${i}`,
        locale: "en",
        content: [],
        status: "live",
        isPublished: true,
      });
      assert.equal(created.status, 201, JSON.stringify(created));
      ids.push(created.data.id);
      assert.equal(
        (
          await request(`/${kind}/${created.data.id}`, "PUT", {
            locale: "bn",
            title: `বাংলা ${i}`,
            content: [],
            expectedRevision: 0,
            isPublished: true,
          })
        ).status,
        200,
      );
    }
    for (const id of ids.slice(0, limit))
      assert.equal(
        (await request(`/${kind}/${id}`, "PATCH", { locale: "en", featured: true })).status,
        200,
      );
    let result = await request(`/${kind}/${ids[limit]}`, "PATCH", { locale: "en", featured: true });
    check(
      result.status === 409 && result.code === "FEATURED_LIMIT_REACHED",
      `${kind}: cannot feature more than the configured limit`,
    );
    check(
      (await request(`/${kind}/${ids[0]}`, "PATCH", { locale: "bn", featured: true })).status ===
        200,
      `${kind}: Bengali selection is independent of full English selection`,
    );
    result = await request(`/${kind}/${ids[limit]}`, "PUT", {
      locale: "en",
      expectedRevision: 1,
      title: "Editor bypass",
      featured: true,
    });
    check(result.status === 409, `${kind}: editor content saves cannot bypass the limit`);
    result = await request(`/${kind}`, "POST", {
      title: "Create bypass",
      slug: `create-bypass-${kind}`,
      locale: "en",
      featured: true,
    });
    check(
      result.status === 409 && !(await models[kind]!.findOne({ slug: `create-bypass-${kind}` })),
      `${kind}: failed featured creation is rolled back`,
    );
    if (kind === "projects")
      check(
        (await request(`/${kind}/${ids[limit]}`, "PATCH", { locale: "en", isFeatured: true }))
          .status === 409,
        "Legacy project alias cannot bypass the limit",
      );
    const removed = await request(`/${kind}/${ids[0]}`, "PATCH", { locale: "en", featured: false });
    check(
      removed.status === 200 && removed.data.featuredLocales.bn && !removed.data.featuredLocales.en,
      `${kind}: unfeature changes only the selected language`,
    );
    check(
      (await request(`/${kind}/${ids[limit]}`, "PATCH", { locale: "en", featured: true }))
        .status === 200,
      `${kind}: unfeaturing frees one slot`,
    );
    await request(`/${kind}/${ids[1]}`, "PATCH", { locale: "en", featured: false });
    await request(`/${kind}/${ids[2]}`, "PATCH", { locale: "en", featured: false });
    const concurrent = await Promise.all(
      [ids[1], ids[2], ids[limit + 1]].map((id) =>
        request(`/${kind}/${id}`, "PATCH", { locale: "en", featured: true }),
      ),
    );
    check(
      concurrent.filter((r) => r.status === 200).length === 2 &&
        concurrent.filter((r) => r.status === 409).length === 1,
      `${kind}: concurrent requests cannot exceed the remaining slots`,
    );
    const selected = await request(
      `/${kind}?locale=en&featured=true&limit=100`,
      "GET",
      undefined,
      false,
    );
    check(
      selected.data.length === limit,
      `${kind}: public featured results respect the language and selected limit`,
    );
    let settings = await request("/content/featured-settings?admin=true");
    const lower = structuredClone(settings.data.limits);
    lower.en[kind] = limit - 1;
    result = await request("/content/featured-settings", "PUT", {
      limits: lower,
      expectedVersion: settings.data.version,
    });
    check(
      result.status === 409 && result.code === "FEATURED_LIMIT_TOO_LOW",
      `${kind}: lowering below the selected count requires unfeaturing first`,
    );
    settings = await request("/content/featured-settings?admin=true");
    const larger = structuredClone(settings.data.limits);
    larger.en[kind] = limit + 1;
    result = await request("/content/featured-settings", "PUT", {
      limits: larger,
      expectedVersion: settings.data.version,
    });
    check(
      result.status === 200 && result.data.limits.en[kind] === limit + 1,
      `${kind}: admin can change this language's limit`,
    );
    check(
      (await request("/content/featured-settings?locale=bn", "GET", undefined, false)).data.limits[
        kind
      ] === limit,
      `${kind}: English limit changes leave Bengali limits unchanged`,
    );
  }
  const settings = await request("/content/featured-settings?admin=true");
  check(
    (
      await request("/content/featured-settings", "PUT", {
        limits: settings.data.limits,
        expectedVersion: -1,
      })
    ).code === "FEATURED_SETTINGS_CHANGED",
    "Settings saves reject stale versions",
  );
  const invalid = structuredClone(settings.data.limits);
  invalid.en.projects = -1;
  check(
    (
      await request("/content/featured-settings", "PUT", {
        limits: invalid,
        expectedVersion: settings.data.version,
      })
    ).code === "FEATURED_LIMIT_INVALID",
    "Negative and invalid limits are rejected",
  );
  check(
    (
      await request(
        "/content/featured-settings",
        "PUT",
        { limits: settings.data.limits, expectedVersion: settings.data.version },
        false,
      )
    ).status === 401,
    "Anonymous visitors cannot change limits",
  );
  const beforeMigration = await models.projects!.find({}).lean();
  const migration = await initializeFeaturedSelections(models, materialize);
  check(!migration?.skipped, "Initial selection preserves existing published homepage content");
  const afterMigration = await models.projects!.find({}).lean();
  check(
    JSON.stringify(beforeMigration.map((r) => r.contentLocales)) ===
      JSON.stringify(afterMigration.map((r) => r.contentLocales)),
    "Selection migration never changes drafts or published snapshots",
  );
  check(
    (await initializeFeaturedSelections(models, materialize))?.skipped,
    "Selection migration is idempotent",
  );
  for (const row of await models["case-studies"]!.find({}).lean())
    await request(`/case-studies/${row._id}`, "PATCH", { locale: "bn", featured: false });
  const zeroConfig = await request("/content/featured-settings?admin=true");
  zeroConfig.data.limits.bn["case-studies"] = 0;
  check(
    (
      await request("/content/featured-settings", "PUT", {
        limits: zeroConfig.data.limits,
        expectedVersion: zeroConfig.data.version,
      })
    ).status === 200,
    "Zero can disable a section once selections are removed",
  );
  check(
    (await request("/content/featured-settings?locale=bn", "GET", undefined, false)).data.limits[
      "case-studies"
    ] === 0,
    "Public homepage receives the updated zero limit",
  );
  const report = { success: true, assertions: checks.length, checks };
  fs.writeFileSync(
    "../.bilingual-work/featured-workflow-verification.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify({ success: true, assertions: checks.length }));
} finally {
  if (/^aam_featured_test_\d+$/.test(database)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
