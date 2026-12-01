import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { validateBlocks } from "../src/modules/content/blocks.js";

// Serverless module loaders can disable synchronous require(ESM), even when
// a developer's local Node.js supports it. Exercise that compatibility boundary.
const dependency = spawnSync(
  process.execPath,
  [
    "--no-experimental-require-module",
    "--input-type=module",
    "-e",
    'const { JSDOM } = await import("jsdom"); const dom = new JSDOM(""); console.log(dom.window.document.nodeType); dom.window.close();',
  ],
  { encoding: "utf8" },
);
if (dependency.status !== 0) {
  console.error(dependency.stderr);
  throw new Error("Flowchart DOM dependency cannot load without require(ESM)");
}
assert.equal(dependency.stdout.trim(), "9");
const diagram = {
  id: "runtime-flowchart",
  type: "markdown",
  data: {
    markdown:
      "```mermaid\nflowchart TD\nA[Save project] --> B{Valid blocks?}\nB -->|Yes| C[Persist draft]\n```",
  },
};
const blocks = [
  { id: "intro", type: "paragraph", data: { text: "Project documentation" } },
  diagram,
];
assert.deepEqual(await validateBlocks(blocks), blocks);
const bengali = structuredClone(diagram);
bengali.data.markdown = "```mermaid\nflowchart TD\nA[খসড়া সেভ] --> B[রিভিউ ও প্রকাশ]\n```";
await validateBlocks([bengali]);
await assert.rejects(
  validateBlocks([{ ...diagram, data: { markdown: "```mermaid\nflowchart TD\nA[Unclosed\n```" } }]),
);
await assert.rejects(
  validateBlocks([
    {
      ...diagram,
      data: { markdown: '```mermaid\nflowchart TD\nA --> B\nclick A "javascript:alert(1)"\n```' },
    },
  ]),
);
const report = {
  success: true,
  node: process.version,
  requireEsmDisabled: true,
  checks: [
    "DOM dependency imports in a restricted module loader",
    "Mixed native and flowchart blocks validate",
    "Bengali flowchart validates",
    "Invalid syntax rejected",
    "Executable flowchart directive rejected",
  ],
};
fs.writeFileSync(
  "../.bilingual-work/project-save-runtime-verification.json",
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report));
