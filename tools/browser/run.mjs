// Runs every browser test (needs Chrome; see tools/browser/common.mjs). Uses the site on http://localhost:8765 when it is served
// (python -m http.server 8765), otherwise serves the project folder there itself until the tests end.
//   node tools/browser/run.mjs
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSite } from "./common.mjs";
const site = await ensureSite();
const dir = path.dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const f of ["objectives.mjs", "notes-arrows.mjs", "quiz-edit.mjs", "policy-and-fonts.mjs", "workspace-demo.mjs", "real-paths.mjs", "two-step.mjs", "authoring-demo.mjs", "edit-demo.mjs", "edit-real.mjs", "a11y.mjs", "a11y-states.mjs", "a11y-phone.mjs", "account-flows.mjs", "phone-shots.mjs", "own-demo.mjs"]) {
  const run = () => new Promise((ok) => { const c = spawn(process.execPath, [path.join(dir, f)]); let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d)); const t = setTimeout(() => c.kill(), 900000); c.on("close", (status) => { clearTimeout(t); ok({ status, stdout: out, stderr: "" }); }); });
  let r = await run(); // not spawnSync: this process serves the site to the test while it runs
  if (r.status !== 0) { console.log(`retrying ${f} once (browser tests can be slow on a busy machine)`); r = await run(); }
  const out = (r.stdout || "") + (r.stderr || "");
  const lines = out.split("\n").filter(Boolean), bad = lines.filter((l) => /^FAIL|^ERRORS|^PAGEERR|Error/.test(l));
  console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${f}  (${lines.filter((l) => l.startsWith("PASS")).length} checks passed${bad.length ? ", " + bad.length + " problem lines" : ""})`);
  if (r.status !== 0) { failed++; console.log(out.split("\n").filter((l) => !l.startsWith("PASS")).join("\n")); }
}
await site.close();
process.exit(failed ? 1 : 0);
