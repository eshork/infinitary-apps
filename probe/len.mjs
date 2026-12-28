import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
writeFileSync("len.sh", `#!/usr/bin/bash\nV=$2\nexport V\necho "arg \${#V}"\nexec node -e 'console.log("env", (process.env.V||"").length)'\n`);
for (const bash of ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files\\Git\\usr\\bin\\bash.exe"])
  for (const size of [4000, 8000, 8200, 12000, 16000, 20000, 24000, 28000, 30000, 32000]) {
    const r = spawnSync(bash, ["len.sh", "-c", `{ printf %s '${"x".repeat(size)}' | wc -c\n} 2>&1`], { encoding: "utf8" });
    console.log(bash, size, r.error?.code ?? "", r.stdout.trim().replace(/\s+/g, " "), r.stderr.slice(0, 200));
  }
