import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
const { env } = await import("../src/lib/env.js");
const r = await fetch(
  `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.GITHUB_REPO_NAME}/git/trees/${env.GITHUB_BRANCH}?recursive=1`,
  { headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, "User-Agent": "portfolio" } },
);
const j: any = await r.json();
console.log(
  JSON.stringify({
    status: r.status,
    paths: j.tree?.filter((x: any) => !x.path.startsWith("images/")).map((x: any) => x.path),
  }),
);
