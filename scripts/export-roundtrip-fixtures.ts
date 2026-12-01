import fs from "node:fs";
import dns from "node:dns";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models } = await import("../src/modules/content/content.service.js");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
try {
  const fixtures = [];
  for (const [kind, model] of Object.entries(models))
    for (const row of (await model.find({}).lean()) as any[])
      for (const [locale, v] of Object.entries(row.contentLocales || {}) as any[])
        if (v.draft) fixtures.push({ kind, slug: row.slug, locale, blocks: v.draft.content });
  fs.writeFileSync("../.bilingual-work/roundtrip-fixtures.json", JSON.stringify(fixtures));
  console.log(JSON.stringify({ fixtures: fixtures.length }));
} finally {
  await mongoose.disconnect();
}
