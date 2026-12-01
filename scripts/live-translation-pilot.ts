import fs from "node:fs";
import { loadRuntimeEnv } from "./runtime-env.js";
loadRuntimeEnv();
const { callGemini } = await import("../src/modules/content/translation.service.js");
const { env } = await import("../src/lib/env.js");
const model = process.env.GEMINI_MODEL || env.GEMINI_MODEL;
const samples = [];
for (const [target, text] of [
  [
    "en",
    "এই পোর্টফোলিওতে বাংলা খসড়া সেভ করে English অনুবাদ রিভিউয়ের পরে প্রকাশ করা হয়। API ও GitHub ব্যবহার করা হয়েছে।",
  ],
  [
    "bn",
    "Save the article as a draft. Review the English translation before publishing. Keep technical terms such as API and GitHub unchanged.",
  ],
] as const) {
  const started = Date.now();
  try {
    const result = await callGemini([{ id: "sample", text }], target, model);
    samples.push({
      target,
      model,
      milliseconds: Date.now() - started,
      success: true,
      text: result.sample,
    });
  } catch (e: any) {
    samples.push({
      target,
      model,
      milliseconds: Date.now() - started,
      success: false,
      message: e.message,
    });
  }
}
fs.writeFileSync(
  "../.bilingual-work/live-translation-pilot.json",
  JSON.stringify(samples, null, 2),
);
console.log(JSON.stringify(samples));
