import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { BSON } from "mongodb";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models, sharedFields, pick } = await import("../src/modules/content/content.service.js");
const { hash, normalizeBlocks } = await import("../src/modules/content/blocks.js");
const baseline = JSON.parse(fs.readFileSync("../.bilingual-work/baseline.json", "utf8"));
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
const report: any[] = [];
try {
  for (const [kind, model] of Object.entries(models)) {
    const collection = kind === "case-studies" ? "casestudies" : kind;
    const rows = BSON.EJSON.parse(
      fs.readFileSync(`${baseline.backup}/${collection}.ejson`, "utf8"),
    );
    for (const before of rows) {
      let after: any = await model.findById(String(before._id)).lean();
      const changed = sharedFields.filter(
        (k) => hash(pick(before, [k])) !== hash(pick(after, [k])),
      );
      if (
        changed.length === 1 &&
        changed[0] === "updatedAt" &&
        process.argv.includes("--restore-migration-timestamp") &&
        after.localizationVersion === 1
      ) {
        await model.collection.updateOne(
          { _id: after._id, updatedAt: after.updatedAt },
          { $set: { updatedAt: before.updatedAt } },
        );
        after = await model.findById(String(before._id)).lean();
      }
      const differences = sharedFields.filter(
        (k) => k !== "updatedAt" && hash(pick(before, [k])) !== hash(pick(after, [k])),
      );
      if (differences.length)
        throw Error(`${kind}/${before.slug}: changed ${differences.join(",")}`);
      if (
        after.contentLocales?.en?.published &&
        hash(after.contentLocales.en.published.content) !==
          hash(normalizeBlocks(before.content || before.longDescription || [], String(before._id)))
      )
        throw Error(`Publication changed: ${before.slug}`);
      report.push({
        kind,
        id: String(before._id),
        slug: before.slug,
        sharedFieldsPreserved: true,
        englishPreserved: true,
      });
    }
  }
  fs.writeFileSync(
    "../.bilingual-work/production-baseline-verification.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify({ success: true, records: report.length }));
} finally {
  await mongoose.disconnect();
}
