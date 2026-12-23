// Run locally from the repository root. Never print credentials to a terminal.
import { spawnSync } from "node:child_process";
import nextEnv from "@next/env";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--copy")) {
  throw new Error("Usage: node scripts/altare-env.mjs [--copy]");
}

nextEnv.loadEnvConfig(process.cwd());
const settings = {
  NODE_ENV: "production",
  FRONTEND_URL: "https://trace-two-livid.vercel.app",
};
for (const name of [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "RIVER_API_KEY",
  process.env.CREATEOS_SANDBOX_API_KEY ? "CREATEOS_SANDBOX_API_KEY" : "CREATEOS_PROJECT_API_KEY",
  "RIVER_MODEL",
  "CREATEOS_SANDBOX_ID",
]) {
  const value = process.env[name]?.trim();
  if (!value && (name === "CREATEOS_SANDBOX_ID" || name === "RIVER_MODEL")) continue;
  if (!value || /[\r\n]/.test(value)) throw new Error(`Check ${name} before deploying.`);
  settings[name] = value;
}

if (args[0] === "--copy") {
  const input = Object.entries(settings).map(([name, value]) => `${name}=${value}`).join("\r\n");
  const copy = spawnSync("clip.exe", { input, stdio: ["pipe", "ignore", "ignore"] });
  if (copy.status !== 0) throw new Error("Run --copy in Windows PowerShell with clip.exe available.");
  console.log("Copied backend secrets. Paste only into Altare production variables, then clear your clipboard.");
} else {
  console.log("Ready to configure:", Object.keys(settings).join(", "));
}
