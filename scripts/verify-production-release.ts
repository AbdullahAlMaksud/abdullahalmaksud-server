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
      bn.status === 200 && bn.json.data.length === 0,
    );
    for (const row of active) {
      check(
        `${row.slug}: Bengali draft awaiting review`,
        !!row.contentLocales.bn?.draft &&
          !row.contentLocales.bn?.published &&
          /[\u0980-\u09ff]/.test(JSON.stringify(row.contentLocales.bn.draft)),
      );
      const source = row.contentLocales.en.draft.content;
      const translated = await validateBlocks(row.contentLocales.bn.draft.content);
      check(
        `${row.slug}: native block structure preserved`,
        JSON.stringify(source.map((b: any) => [b.id, b.type])) ===
          JSON.stringify(translated.map((b: any) => [b.id, b.type])),
      );
      const detail = await get(`/${kind}/${row.slug}?locale=en`);
      check(
        `${row.slug}: public English detail excludes draft data`,
        detail.status === 200 &&
          !JSON.stringify(detail.json).includes("contentLocales") &&
          !JSON.stringify(detail.json).includes("translationJobId"),
      );
      const missing = await get(`/${kind}/${row.slug}?locale=bn`);
      check(
        `${row.slug}: direct missing-language link`,
        missing.status === 200 &&
          missing.json.data.translationUnavailable === true &&
          missing.json.data.availableLocales.includes("en") &&
          !missing.json.data.content,
      );
    }
  }
  for (const path of [
    "/content/translation/config",
    "/content/blogs/6a85ebe1a75c1adbef56d9f6?locale=bn",
    "/blogs?admin=true",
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
