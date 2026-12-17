import { readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const filesIn = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesIn(path) : path.endsWith(".js") ? [path] : [];
});
for (const file of ["server.js", ...filesIn("src"), ...filesIn("tests"), ...filesIn("scripts")]) {
    const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
    if (result.status !== 0) process.exit(1);
}
console.log("JavaScript syntax check passed.");
