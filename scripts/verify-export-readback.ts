import fs from "node:fs";
import dns from "node:dns";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
dns.setServers(["8.8.8.8", "1.1.1.1"]);
const { env } = await import("../src/lib/env.js");
const { models } = await import("../src/modules/content/content.service.js");
const { blocksToMarkdown } = await import("../src/modules/content/blocks.js");
const base = `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.CONTENT_REPO_NAME}`;
const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, "User-Agent": "portfolio-content" };
const repo = await fetch(base, { headers });
assert.equal(repo.status, 200, "Private export repository accessible");
assert.equal(((await repo.json()) as any).private, true, "Export repository private");
await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
const files: any[] = [];
try {
  for (const [kind, model] of Object.entries(models))
    for (const row of (await model.find({}).lean()) as any[])
      for (const locale of ["en", "bn"])
        for (const stage of ["draft", "published"]) {
          const v = row.contentLocales?.[locale];
          const doc = v?.[stage];
          if (!doc) continue;
          const sync = row.contentSync?.[locale]?.[stage];
          assert.equal(sync?.status, "synced");
          assert.equal(sync.repository, env.CONTENT_REPO_NAME);
          const r = await fetch(`${base}/contents/${sync.path}?ref=${env.CONTENT_REPO_BRANCH}`, {
            headers,
            signal: AbortSignal.timeout(15000),
          });
          assert.equal(r.status, 200, sync.path);
          const j: any = await r.json();
          const text = Buffer.from(j.content, "base64").toString("utf8");
          assert.ok(
            text.endsWith("\n\n" + blocksToMarkdown(doc.content || []) + "\n"),
            `${sync.path}: canonical block Markdown body`,
          );
          const metadata = Object.fromEntries(
            text
              .split("\n")
              .slice(1, text.split("\n").indexOf("---", 1))
              .map((line) => {
                const index = line.indexOf(":");
                return [line.slice(0, index), JSON.parse(line.slice(index + 1).trim())];
              }),
          );
          assert.equal(metadata.id, String(row._id));
          assert.equal(metadata.locale, locale);
          assert.equal(metadata.stage, stage);
          assert.equal(
            metadata.sourceRevision,
            (stage === "published" ? v.publishedSourceRevision : v.sourceRevision) || null,
          );
          files.push({
            kind,
            id: String(row._id),
            locale,
            stage,
            path: sync.path,
            bytes: Buffer.byteLength(text),
            sha: j.sha,
            verified: true,
          });
        }
  fs.writeFileSync(
    "../.bilingual-work/content-export-readback.json",
    JSON.stringify(
      {
        success: true,
        repository: `${env.GITHUB_REPO_OWNER}/${env.CONTENT_REPO_NAME}`,
        private: true,
        files,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ success: true, files: files.length }));
} finally {
  await mongoose.disconnect();
}
