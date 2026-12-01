import fs from "node:fs";
import dns from "node:dns";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { BSON } from "mongodb";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models } = await import("../src/modules/content/content.service.js");
const { hash, validateBlocks } = await import("../src/modules/content/blocks.js");
const snapshotPath = "../.bilingual-work/project-save-before.ejson";
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
try {
  const record: any = await models.projects!.findById("6b0e58df7630c97e7032a841").lean();
  assert.ok(record, "Project exists");
  if (process.argv.includes("--capture")) {
    if (fs.existsSync(snapshotPath)) throw Error("Keep the original pre-save snapshot");
    fs.writeFileSync(snapshotPath, BSON.EJSON.stringify(record, { relaxed: false }));
    console.log(
      JSON.stringify({
        captured: true,
        title: record.title,
        revision: record.contentLocales.en.revision,
      }),
    );
  } else {
    const before = BSON.EJSON.parse(fs.readFileSync(snapshotPath, "utf8"));
    assert.ok(
      record.contentLocales.en.revision > before.contentLocales.en.revision,
      "Admin save advanced English draft revision",
    );
    for (const locale of ["en", "bn"])
      assert.equal(
        hash(record.contentLocales[locale]?.published || null),
        hash(before.contentLocales[locale]?.published || null),
        `Published ${locale} snapshot remains unchanged`,
      );
    await validateBlocks(record.contentLocales.en.draft.content);
    const sync = record.contentSync.en.draft;
    assert.equal(sync.status, "synced", "New project draft Markdown export synced");
    const report = {
      success: true,
      project: record.slug,
      previousRevision: before.contentLocales.en.revision,
      savedRevision: record.contentLocales.en.revision,
      blocks: record.contentLocales.en.draft.content.length,
      diagrams: record.contentLocales.en.draft.content.filter((b: any) => b.type === "markdown")
        .length,
      publicationsPreserved: true,
      export: { status: sync.status, path: sync.path, repository: sync.repository },
    };
    fs.writeFileSync(
      "../.bilingual-work/project-save-production-verification.json",
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
  }
} finally {
  await mongoose.disconnect();
}
