import fs from "node:fs";
import dotenv from "dotenv";

// Vercel does not export sensitive variables. Retain local values for those
// entries; use downloaded production values for nonempty entries such as DB URI.
export function loadRuntimeEnv(overrides: Record<string, string> = {}) {
  const values: Record<string, string> = {};
  for (const name of [".env", ".env.production", ".env.bilingual.production"]) {
    if (!fs.existsSync(name)) continue;
    for (const [key, value] of Object.entries(dotenv.parse(fs.readFileSync(name))))
      if (value.trim()) values[key] = value.trim();
  }
  Object.assign(process.env, values, { NODE_ENV: "test" }, overrides);
  return values;
}
