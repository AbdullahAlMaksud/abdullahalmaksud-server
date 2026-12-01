import fs from "node:fs";
import dns from "node:dns";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models } = await import("../src/modules/content/content.service.js");
const { validateBlocks } = await import("../src/modules/content/blocks.js");
const checks: any[] = [];
const check = (label: string, value: unknown) => {
  assert.ok(value, label);
  checks.push({ label, passed: true });
};
const origin = "https://api.abdullahalmaksud.com/api/v1";
async function get(path: string) {
  const r = await fetch(origin + path, { signal: AbortSignal.timeout(20000) });
  return { status: r.status, json: (await r.json()) as any };
}
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
try {
  for (const [kind, model] of Object.entries(models)) {
    const rows: any[] = await model.find({}).lean();
    const active = rows.filter((r) => r.contentLocales.en?.published && r.status !== "archived");
    const en = await get(`/${kind}?locale=en&limit=100`);
    check(
      `${kind}: English public count`,
      en.status === 200 && en.json.data.length === active.length,
    );
    const bn = await get(`/${kind}?locale=bn&limit=100`);
    check(
      `${kind}: unpublished Bengali drafts hidden`,
      bn.status === 200 &&
        bn.json.data.length ===
          rows.filter((r) => r.contentLocales.bn?.published && r.status !== "archived").length,
    );
    for (const row of active) {
      check(
        `${row.slug}: Bengali source remains available`,
        !!row.contentLocales.bn?.draft &&
          /[\u0980-\u09ff]/.test(JSON.stringify(row.contentLocales.bn.draft)),
      );
      const translated = await validateBlocks(row.contentLocales.bn.draft.content);
      check(`${row.slug}: current Bengali native blocks validate`, Array.isArray(translated));
      const detail = await get(`/${kind}/${row.slug}?locale=en`);
      check(
        `${row.slug}: public English detail excludes draft data`,
        detail.status === 200 &&
          !JSON.stringify(detail.json).includes("contentLocales") &&
          !JSON.stringify(detail.json).includes("translationJobId"),
      );
      const missing = await get(`/${kind}/${row.slug}?locale=bn`);
      check(
        `${row.slug}: direct Bengali link matches publication`,
        missing.status === 200 &&
          (row.contentLocales.bn?.published
            ? !missing.json.data.translationUnavailable && Array.isArray(missing.json.data.content)
            : missing.json.data.translationUnavailable === true &&
              missing.json.data.availableLocales.includes("en") &&
              !missing.json.data.content),
      );
    }
  }
  for (const path of [
    "/content/translation/config",
    "/content/blogs/6a85ebe1a75c1adbef56d9f6?locale=bn",
    "/blogs?admin=true",
    "/cvs",
    "/cvs/6b0f1c8f35d63bd32471f062",
    "/cvs/6b0f1c8f35d63bd32471f062/markdown",
  ]) {
    const r = await get(path);
    check(`${path}: anonymous access denied`, r.status === 401 || r.status === 403);
  }
  const removal = JSON.parse(
    fs.readFileSync("../.bilingual-work/asset-export-removal-backup.json", "utf8"),
  );
  for (const file of removal.files) {
    const r = await fetch(`${env.ASSET_CDN_BASE_URL}/${file.path}`, {
      signal: AbortSignal.timeout(15000),
    });
    check(
      `CDN editorial path denied: ${file.path}`,
      r.status === 404 && r.headers.get("cache-control") === "no-store",
    );
  }
  const health = await fetch(env.ASSET_CDN_BASE_URL + "/health");
  check("CDN health unaffected", health.status === 200);
  const row: any = await models.projects!.findOne({ slug: "bonton" }).lean();
  const cover = row.coverImage || row.cover || row.logo;
  if (cover) {
    const url = cover.startsWith("http")
      ? cover
      : env.ASSET_CDN_BASE_URL + "/" + cover.replace(/^\//, "");
    const r = await fetch(url);
    check("Public project media remains reachable", r.status === 200);
  }
  fs.writeFileSync(
    "../.bilingual-work/production-release-verification.json",
    JSON.stringify({ success: true, assertions: checks.length, checks }, null, 2),
  );
  console.log(JSON.stringify({ success: true, assertions: checks.length }));
} finally {
  await mongoose.disconnect();
}
