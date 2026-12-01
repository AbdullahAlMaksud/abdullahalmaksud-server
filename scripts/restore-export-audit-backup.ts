import fs from "node:fs";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
const { env } = await import("../src/lib/env.js");
const cleanup = JSON.parse(fs.readFileSync("../.bilingual-work/asset-origin-cleanup.json", "utf8"));
const repo = `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.GITHUB_REPO_NAME}`;
const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, "User-Agent": "portfolio-content" };
async function get(path: string): Promise<any> {
  const r = await fetch(repo + path, { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw Error(`Backup read HTTP ${r.status}`);
  return r.json();
}
const commit = await get(`/git/commits/${cleanup.recoverableCommit}`);
const tree = await get(`/git/trees/${commit.tree.sha}?recursive=1`);
const files = [];
for (const file of tree.tree.filter(
  (f: any) => f.type === "blob" && f.path.startsWith("content/"),
)) {
  const blob = await get(`/git/blobs/${file.sha}`);
  files.push({ ...file, content: blob.content });
}
if (files.length !== cleanup.removed) throw Error("Incomplete audit backup");
fs.writeFileSync(
  "../.bilingual-work/asset-export-removal-backup.json",
  JSON.stringify({ head: cleanup.recoverableCommit, files }, null, 2),
);
console.log(JSON.stringify({ restored: files.length }));
