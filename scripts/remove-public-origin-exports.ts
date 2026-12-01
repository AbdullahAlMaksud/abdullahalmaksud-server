import fs from "node:fs";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
const { env } = await import("../src/lib/env.js");
const repo = `/repos/${env.GITHUB_REPO_OWNER}/${env.GITHUB_REPO_NAME}`;
async function api(path: string, method = "GET", body?: unknown): Promise<any> {
  const r = await fetch("https://api.github.com" + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "portfolio-content",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json();
  if (!r.ok) throw Error(`GitHub ${r.status}: ${j.message}`);
  return j;
}
const head = await api(`${repo}/git/ref/heads/${env.GITHUB_BRANCH}`);
const commit = await api(`${repo}/git/commits/${head.object.sha}`);
const tree = await api(`${repo}/git/trees/${commit.tree.sha}?recursive=1`);
if (tree.truncated) throw Error("Truncated tree");
const files = tree.tree.filter((e: any) => e.type === "blob" && e.path.startsWith("content/"));
for (const f of files)
  if (
    !/^content\/(blogs|case-studies|projects)\/[a-f0-9]{24}\/(en|bn)\/(draft|published)-r\d+\.md$/.test(
      f.path,
    )
  )
    throw Error("Unexpected file");
const backup = [];
for (const f of files) {
  const b = await api(`${repo}/git/blobs/${f.sha}`);
  backup.push({ ...f, content: b.content });
}
if (files.length) {
  fs.writeFileSync(
    "../.bilingual-work/asset-export-removal-backup.json",
    JSON.stringify({ head: head.object.sha, files: backup }, null, 2),
  );
  const t = await api(`${repo}/git/trees`, "POST", {
    base_tree: commit.tree.sha,
    tree: files.map((f: any) => ({ path: f.path, mode: "100644", type: "blob", sha: null })),
  });
  const next = await api(`${repo}/git/commits`, "POST", {
    message: "fix(content): remove editorial exports from public asset origin",
    tree: t.sha,
    parents: [head.object.sha],
  });
  await api(`${repo}/git/refs/heads/${env.GITHUB_BRANCH}`, "PATCH", {
    sha: next.sha,
    force: false,
  });
  fs.writeFileSync(
    "../.bilingual-work/asset-origin-cleanup.json",
    JSON.stringify(
      { removed: files.length, recoverableCommit: head.object.sha, cleanupCommit: next.sha },
      null,
      2,
    ),
  );
}
console.log(JSON.stringify({ removed: files.length, recoverableCommit: head.object.sha }));
