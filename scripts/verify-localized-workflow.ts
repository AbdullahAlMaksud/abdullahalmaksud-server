import assert from "node:assert/strict";
import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { Hono } from "hono";
import { loadRuntimeEnv } from "./runtime-env.js";
const database = `aam_bilingual_test_${Date.now()}`;
loadRuntimeEnv({ MONGODB_DB_NAME: database, GITHUB_TOKEN: "" });
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { contentRoutes } = await import("../src/modules/content/content.routes.js");
const { models, materialize, revisionOf, ContentError, syncContent } =
  await import("../src/modules/content/content.service.js");
const {
  TranslationJob,
  advanceTranslation,
  translationManifest,
  validateTranslations,
  assembleTranslation,
} = await import("../src/modules/content/translation.service.js");
const { validateBlocks, blocksToMarkdown, normalizeBlocks } =
  await import("../src/modules/content/blocks.js");
const checks: string[] = [];
const check = (value: unknown, label: string) => {
  assert.ok(value, label);
  checks.push(label);
};
const app = new Hono<any>();
// This fixture-only identity middleware is never imported by the real API.
app.use("*", async (c, next) => {
  if (c.req.header("x-test-role")) {
    c.set("user", { id: "test-editor", role: c.req.header("x-test-role") });
    c.set("session", { id: "test-session" });
  }
  await next();
});
app.route("/api/v1", contentRoutes);
async function request(path: string, method = "GET", body?: any, role?: string) {
  const response = await app.request("http://localhost/api/v1" + path, {
    method,
    headers: { "Content-Type": "application/json", ...(role ? { "x-test-role": role } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json: any = await response.json();
  return { status: response.status, ...json };
}
const blocks = [
  {
    id: "intro",
    type: "paragraph",
    data: {
      text: "বাংলা মূল লেখা **গুরুত্বপূর্ণ**। API এবং `const n = 42` অক্ষুণ্ণ থাকবে। [Source](https://example.com/path)",
    },
  },
  {
    id: "diagram",
    type: "markdown",
    data: {
      markdown:
        '```mermaid\nflowchart TD\naccTitle: Publication flow\nA["Save draft"] -->|"Review"| B["Publish"]\n```',
    },
  },
  { id: "code", type: "code", data: { language: "ts", code: "const n = 42;" } },
  { id: "table", type: "table", data: { headers: ["Item", "Value"], rows: [["Total", "100%"]] } },
];
const ids: Record<string, string> = {};
await mongoose.connect(env.MONGODB_URI, { dbName: database });
try {
  for (const kind of Object.keys(models)) {
    const created = await request(
      `/${kind}`,
      "POST",
      {
        title: "বাংলা প্রথম খসড়া",
        slug: `test-${kind}`,
        content: blocks,
        locale: "bn",
        isPublished: false,
        description: "মূল বিবরণ",
        status: "prototype",
      },
      "admin",
    );
    check(created.status === 201, `${kind}: create Bengali native draft`);
    ids[kind] = created.data.id;
    const id = created.data.id;
    check(/^[a-f\d]{24}$/.test(id), `${kind}: valid stable record ID`);
    check(
      (await request(`/${kind}?locale=bn`)).data.length === 0,
      `${kind}: Bengali draft hidden in public list`,
    );
    check(
      (await request(`/${kind}/test-${kind}`)).status === 404,
      `${kind}: wholly unpublished detail is 404`,
    );
    check(
      (await request(`/${kind}?admin=true`)).status === 401,
      `${kind}: anonymous cannot select admin projection`,
    );
    check(
      (await request(`/${kind}/id/${id}`)).status === 401,
      `${kind}: anonymous cannot inspect draft by ID`,
    );
    const bnPub = await request(
      `/content/${kind}/${id}/bn/publish`,
      "POST",
      { expectedRevision: 1 },
      "admin",
    );
    check(
      bnPub.status === 200 && bnPub.data.localization.bn.isPublished,
      `${kind}: independently publish Bengali`,
    );
    check(
      bnPub.data.localization.bn.sync.published.status === "failed",
      `${kind}: GitHub failure is visible without losing publication`,
    );
    const enMissing = await request(`/${kind}/test-${kind}`);
    check(
      enMissing.status === 200 && enMissing.data.translationUnavailable,
      `${kind}: missing English offers language availability`,
    );
    check(
      !enMissing.data.content && !enMissing.data.title && !enMissing.data.localization,
      `${kind}: missing-language response does not leak Bengali/draft prose`,
    );
    check(
      (await request(`/${kind}?locale=en`)).data.length === 0,
      `${kind}: missing English excluded from list and counts`,
    );
    const english = await request(
      `/${kind}/${id}`,
      "PUT",
      {
        locale: "en",
        expectedRevision: 0,
        expectedSourceRevision: bnPub.data.draftRevisionHash,
        title: "Published English",
        content: blocks,
        isPublished: true,
      },
      "admin",
    );
    check(english.status === 200, `${kind}: publish English without modifying Bengali`);
    check(
      english.data.localization.en.contentMode === "independent",
      `${kind}: manual English is independent by default`,
    );
    // Explicitly model an AI translation for the stale-source review checks below.
    await models[kind]!.updateOne(
      { _id: id },
      {
        $set: {
          "contentLocales.en.contentMode": "translation",
          "contentLocales.en.sourceRevision": bnPub.data.draftRevisionHash,
        },
      },
    );
    const updated = await request(
      `/${kind}/${id}`,
      "PUT",
      {
        locale: "bn",
        expectedRevision: 2,
        title: "নতুন অপ্রকাশিত বাংলা",
        content: blocks,
        isPublished: false,
      },
      "admin",
    );
    check(updated.status === 200, `${kind}: save draft after publication`);
    check(
      (await request(`/${kind}/test-${kind}?locale=bn`)).data.title === "বাংলা প্রথম খসড়া",
      `${kind}: draft save retains published Bengali snapshot`,
    );
    const stalePublish = await request(
      "/" + kind + "/" + id,
      "PUT",
      {
        locale: "en",
        expectedRevision: 1,
        expectedSourceRevision: bnPub.data.draftRevisionHash,
        isPublished: true,
      },
      "admin",
    );
    check(
      stalePublish.status === 409,
      kind + ": publication rejects a source changed after review",
    );
    const metadata = await request("/" + kind + "/" + id, "PUT", { featured: true }, "admin");
    check(
      metadata.status === 200,
      kind + ": shared metadata updates do not require or overwrite a language draft",
    );
    const en = await request(`/${kind}/test-${kind}?locale=en`);
    check(en.data.title === "Published English", `${kind}: Bengali edit retains published English`);
    check(
      !JSON.stringify(en).includes("নতুন অপ্রকাশিত বাংলা") && !en.data.localization,
      `${kind}: anonymous projection excludes all draft state`,
    );
    check(
      (
        await request(
          `/${kind}/${id}`,
          "PUT",
          { locale: "bn", expectedRevision: 2, title: "Stale overwrite" },
          "admin",
        )
      ).status === 409,
      `${kind}: reject stale revision`,
    );
    check(
      (
        await request(
          `/${kind}/${id}`,
          "PUT",
          {
            locale: "bn",
            expectedRevision: 3,
            content: [{ id: "bad", type: "markdown", data: { markdown: "# Whole article" } }],
          },
          "admin",
        )
      ).status === 400,
      `${kind}: reject article text in Markdown block`,
    );
    check(
      (await request(`/${kind}?locale=en&search=অপ্রকাশিত`)).pagination.total === 0,
      `${kind}: search and pagination use published locale only`,
    );
    const unpublished = await request(
      `/content/${kind}/${id}/en/unpublish`,
      "POST",
      { expectedRevision: 1 },
      "admin",
    );
    check(
      unpublished.status === 200 && !(await request(`/${kind}?locale=en`)).data.length,
      `${kind}: unpublish only selected language`,
    );
    check(
      (await request(`/${kind}?locale=bn`)).data.length === 1,
      `${kind}: unpublish English preserves Bengali publication`,
    );
    const latestSource: any = await models[kind]!.findById(id).lean();
    await request(
      `/content/${kind}/${id}/en/publish`,
      "POST",
      {
        expectedRevision: 1,
        expectedSourceRevision: revisionOf(materialize(latestSource, kind), "bn"),
      },
      "admin",
    );
  }
  const kind = "blogs",
    id = ids.blogs!;
  const reverse = await request(
    `/content/${kind}/${id}/translations`,
    "POST",
    { sourceLocale: "en", targetLocale: "bn" },
    "admin",
  );
  check(
    reverse.status === 400 && reverse.message.includes("written manually"),
    "Bengali drafts cannot be generated by AI",
  );
  const legacyReverse = await TranslationJob.create({
    kind,
    contentId: id,
    sourceLocale: "en",
    targetLocale: "bn",
    state: "paused",
    cursor: 0,
    units: [],
  });
  const reverseAdvance = await request(
    `/content/translations/${legacyReverse._id}/advance`,
    "POST",
    {},
    "admin",
  );
  check(
    reverseAdvance.status === 400 &&
      (await TranslationJob.findById(legacyReverse._id).lean())?.cursor === 0,
    "legacy reverse translation jobs cannot generate Bengali content",
  );
  async function start() {
    const raw: any = await models.blogs!.findById(id).lean();
    const record = materialize(raw, kind);
    const r = await request(
      `/content/${kind}/${id}/translations`,
      "POST",
      {
        sourceLocale: "bn",
        targetLocale: "en",
        expectedSourceRevision: revisionOf(record, "bn"),
        expectedTargetRevision: record.contentLocales.en.revision,
      },
      "admin",
    );
    check(r.status === 201, "start saved-source translation job");
    return r.data.id;
  }
  const sourceRecord: any = await models.blogs!.findById(id).lean();
  const { units, fields } = translationManifest(
    materialize(sourceRecord, kind).contentLocales.bn.draft,
    ["API"],
  );
  const identical = Object.fromEntries(units.map((u) => [u.id, u.text]));
  const rebuilt = assembleTranslation(
    materialize(sourceRecord, kind).contentLocales.bn.draft,
    fields,
    identical,
  );
  check(
    JSON.stringify(rebuilt.content) ===
      JSON.stringify(materialize(sourceRecord, kind).contentLocales.bn.draft.content),
    "text manifest round-trip preserves code, URLs, table, diagram and IDs",
  );
  assert.throws(() => validateTranslations(units, []));
  checks.push("reject incomplete translation units");
  assert.throws(() =>
    validateTranslations([{ id: "u", text: "Keep __KEEP_0__" }], [{ id: "u", text: "Lost code" }]),
  );
  checks.push("reject changed protected tokens");
  const shapes = {
    content: [
      {
        id: "shapes",
        type: "markdown",
        data: {
          markdown:
            "```mermaid\nflowchart TD\nA(Rounded label) --> B((Circle label))\nB --> C{Decision label}\nC -->|Edge label| D[Rectangle label]\n```",
        },
      },
    ],
  };
  const shapeManifest = translationManifest(shapes);
  check(
    shapeManifest.units.length === 5 && shapeManifest.units.every((u) => u.text.endsWith("label")),
    "flowchart translation includes rounded, circular, decision, edge and rectangle labels",
  );
  const originalRepo = env.CONTENT_REPO_NAME;
  env.CONTENT_REPO_NAME = env.GITHUB_REPO_NAME;
  env.GITHUB_TOKEN = "configured-test-token";
  try {
    await syncContent("blogs", id, "en", "published");
    const blocked: any = await models.blogs!.findById(id).lean();
    check(
      blocked.contentSync.en.published.status === "failed" &&
        blocked.contentSync.en.published.message.includes("separate private repository"),
      "editorial exports cannot use the public asset origin repository",
    );
  } finally {
    env.CONTENT_REPO_NAME = originalRepo;
    env.GITHUB_TOKEN = "";
  }
  await TranslationJob.init();
  const [jobId, duplicateJob] = await Promise.all([start(), start()]);
  check(jobId === duplicateJob, "concurrent start requests reuse one idempotent job");
  let calls = 0;
  const provider = async (batch: any[]) => {
    calls++;
    await new Promise((r) => setTimeout(r, 25));
    return Object.fromEntries(batch.map((u) => [u.id, u.text]));
  };
  await Promise.all([advanceTranslation(jobId, provider), advanceTranslation(jobId, provider)]);
  check(calls === 1, "two tabs cannot execute or commit the same batch twice");
  let progress: any = await TranslationJob.findById(jobId).lean();
  const cursor = progress.cursor;
  check(cursor > 0, "translation checkpoints completed units");
  check(
    ((await TranslationJob.findById(jobId).lean()) as any).cursor === cursor,
    "paused job retains checkpoint without a worker",
  );
  while (!["completed", "conflict", "retry"].includes(progress.state))
    progress = await advanceTranslation(jobId, provider);
  check(
    progress.state === "completed",
    "reopened driver resumes and finalizes complete translation",
  );
  let raw: any = await models.blogs!.findById(id).lean();
  check(
    raw.contentLocales.en.published.title === "Published English",
    "translation finalization does not auto-publish",
  );
  check(
    raw.contentLocales.en.draft.content[0].id === "intro",
    "translated draft preserves native block identities",
  );
  check(
    raw.contentLocales.en.sourceRevision === revisionOf(materialize(raw, kind), "bn"),
    "translated draft records exact source revision",
  );
  // Recover a process exit after the draft commit but before job completion.
  await TranslationJob.updateOne(
    { _id: jobId },
    { $set: { state: "finalizing", lease: { token: "expired", until: new Date(0) } } },
  );
  check(
    ((await advanceTranslation(jobId, provider)) as any).state === "completed",
    "recover finalization without a duplicate draft commit",
  );
  let conflictId = await start();
  let j: any = await advanceTranslation(conflictId, provider);
  while (j.cursor < j.units.length) j = await advanceTranslation(conflictId, provider);
  raw = await models.blogs!.findById(id).lean();
  await request(
    `/${kind}/${id}`,
    "PUT",
    {
      locale: "en",
      expectedRevision: raw.contentLocales.en.revision,
      title: "Manual English edit",
    },
    "admin",
  );
  check(
    ((await advanceTranslation(conflictId, provider)) as any).state === "conflict",
    "manual target edit fences stale AI finalization",
  );
  check(
    ((await models.blogs!.findById(id).lean()) as any).contentLocales.en.draft.title ===
      "Manual English edit",
    "manual draft survives late AI response",
  );
  conflictId = await start();
  j = await advanceTranslation(conflictId, provider);
  while (j.cursor < j.units.length) j = await advanceTranslation(conflictId, provider);
  raw = await models.blogs!.findById(id).lean();
  await request(
    `/${kind}/${id}`,
    "PUT",
    { locale: "bn", expectedRevision: raw.contentLocales.bn.revision, title: "বাংলা আবার বদলেছে" },
    "admin",
  );
  check(
    ((await advanceTranslation(conflictId, provider)) as any).state === "conflict",
    "source revision change fences stale AI result",
  );
  const failed = await start();
  const failure: any = await advanceTranslation(failed, async () => {
    throw new ContentError("Quota exhausted", 429);
  });
  check(
    failure.state === "retry" && failure.cursor === 0 && failure.nextRetryAt,
    "quota failure retains staged job and retry deadline",
  );
  const before = calls;
  await advanceTranslation(failed, provider);
  check(calls === before, "retry deadline prevents quota hammering");
  await request(`/content/translations/${failed}/cancel`, "POST", {}, "admin");
  const cancelled = await start();
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const enteredPromise = new Promise<void>((r) => (entered = r));
  const pending = advanceTranslation(cancelled, async (batch) => {
    entered();
    await new Promise<void>((r) => (release = r));
    return Object.fromEntries(batch.map((u) => [u.id, u.text]));
  });
  await enteredPromise;
  await request(`/content/translations/${cancelled}/cancel`, "POST", {}, "admin");
  release();
  await pending;
  check(
    ((await TranslationJob.findById(cancelled).lean()) as any).state === "cancelled",
    "cancellation rejects late provider checkpoint",
  );
  check(
    (await request(`/content/translations/${cancelled}/advance`, "POST", {})).status === 401,
    "anonymous cannot advance jobs",
  );
  check(
    (await request(`/content/translation/config`)).status === 401,
    "anonymous cannot inspect translation configuration",
  );
  check(
    (await request(`/content/translation/config`, "GET", undefined, "user")).status === 403,
    "non-admin cannot use translation configuration",
  );
  check(
    !JSON.stringify(
      await request(`/content/translation/config`, "GET", undefined, "admin"),
    ).includes(env.GEMINI_API_KEY!),
    "admin configuration never returns the API secret",
  );
  const markdown = blocksToMarkdown(await validateBlocks(blocks));
  check(
    markdown.includes("| Item | Value |") &&
      markdown.includes("```mermaid") &&
      markdown.includes("const n = 42;"),
    "Markdown export retains table, flowchart and fenced code",
  );
  check(
    normalizeBlocks([{ type: "paragraph", text: "legacy flat text" }])[0]?.data.text ===
      "legacy flat text",
    "migration retains legacy flat native text",
  );
  for (const kind of Object.keys(models)) {
    const slug = `independent-${kind}`;
    const created = await request(
      `/${kind}`,
      "POST",
      {
        locale: "en",
        title: "English first",
        slug,
        content: [],
        isPublished: true,
        status: "prototype",
      },
      "admin",
    );
    check(
      created.status === 201 &&
        created.data.localization.en.isPublished &&
        !created.data.localization.bn.hasDraft,
      `${kind}: publish English first without any Bengali draft`,
    );
    const contentId = created.data.id;
    const missingBn = await request(`/${kind}/${slug}?locale=bn`);
    check(
      missingBn.data.translationUnavailable && !missingBn.data.title,
      `${kind}: English-only content remains unavailable in Bengali`,
    );
    const bengali = await request(
      `/${kind}/${contentId}`,
      "PUT",
      {
        locale: "bn",
        expectedRevision: 0,
        title: "স্বতন্ত্র বাংলা লেখা",
        content: [],
        isPublished: false,
      },
      "admin",
    );
    check(
      bengali.status === 200 && !bengali.data.localization.bn.isPublished,
      `${kind}: create an unrelated Bengali draft after publishing English`,
    );
    const independent = await request(
      `/content/${kind}/${contentId}?locale=en`,
      "GET",
      undefined,
      "admin",
    );
    check(
      !independent.data.localization.en.needsUpdate &&
        !independent.data.localization.en.publishedNeedsUpdate,
      `${kind}: independent English is not stale when Bengali changes`,
    );
    const republished = await request(
      `/content/${kind}/${contentId}/en/publish`,
      "POST",
      {
        expectedRevision: 1,
        expectedSourceRevision: "unrelated-source-revision",
      },
      "admin",
    );
    check(
      republished.status === 200 && !republished.data.localization.bn.isPublished,
      `${kind}: English publishing does not require publishing or reviewing Bengali`,
    );
    check(
      (await request(`/${kind}/${slug}?locale=en`)).data.title === "English first",
      `${kind}: English publication retains its own text`,
    );
    const publishedBn = await request(
      `/content/${kind}/${contentId}/bn/publish`,
      "POST",
      { expectedRevision: 1 },
      "admin",
    );
    check(
      publishedBn.status === 200 && publishedBn.data.localization.en.isPublished,
      `${kind}: publish Bengali later without changing English publication`,
    );
    await request(
      `/content/${kind}/${contentId}/en/unpublish`,
      "POST",
      { expectedRevision: 2 },
      "admin",
    );
    check(
      (await request(`/${kind}/${slug}?locale=bn`)).data.title === "স্বতন্ত্র বাংলা লেখা",
      `${kind}: unpublishing English leaves Bengali live`,
    );
    await models[kind]!.updateOne(
      { _id: contentId },
      {
        $set: {
          "contentLocales.en.contentMode": "translation",
          "contentLocales.en.sourceRevision": "obsolete-source",
          "contentLocales.en.translationJobId": "historical-ai-job",
        },
      },
    );
    const detached = await request(
      `/content/${kind}/${contentId}/en/independent`,
      "POST",
      { expectedRevision: 2 },
      "admin",
    );
    check(
      detached.status === 200 &&
        detached.data.localization.en.contentMode === "independent" &&
        !detached.data.localization.en.isPublished,
      `${kind}: detach an AI draft without publishing it`,
    );
    check(
      (
        await request(
          `/content/${kind}/${contentId}/en/publish`,
          "POST",
          { expectedRevision: 3 },
          "admin",
        )
      ).status === 200,
      `${kind}: detached English publishes without source revision`,
    );
    check(
      (
        await request(
          `/content/${kind}/${contentId}/en/independent`,
          "POST",
          { expectedRevision: 3 },
          "admin",
        )
      ).status === 409,
      `${kind}: independent conversion rejects stale local revisions`,
    );
    check(
      (
        await request(`/content/${kind}/${contentId}/en/independent`, "POST", {
          expectedRevision: 4,
        })
      ).status === 401,
      `${kind}: anonymous visitors cannot detach content`,
    );
  }
  const report = { success: true, database, assertions: checks.length, checks };
  fs.writeFileSync(
    "../.bilingual-work/workflow-verification.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  if (/^aam_bilingual_test_\d+$/.test(database)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
