import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
const { env } = await import("../src/lib/env.js");
const path = "content/blogs/6a85ebe1a75c1adbef56d9f6/bn/draft-r1.md";
const base = env.ASSET_CDN_BASE_URL.replace(/\/$/, "");
const res = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(15000) });
console.log(
  JSON.stringify({
    host: new URL(base).host,
    path,
    status: res.status,
    headers: Object.fromEntries([...res.headers].filter(([k]) => /cache|age|etag|server/i.test(k))),
    bodyIsMarkdown: (await res.text()).startsWith("---"),
  }),
);
