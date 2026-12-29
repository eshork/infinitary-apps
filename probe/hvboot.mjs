// Makes machines from the app's default image and logs how long each step of a start takes, with the machine's own serial console.
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { randomUUID } from "node:crypto";
const W = new URL("../worker-environments/", import.meta.url);
const file = new URL("drivers/windows/hyperv.ts", W);
let s = readFileSync(file, "utf8");
const edit = (a, b) => { if (s.split(a).length !== 2) throw new Error("no " + a); s = s.replace(a, () => b); };
edit("Set-VM -VM $vm -Notes", "Set-VMComPort -VM $vm -Number 1 -Path \"\\\\\\\\.\\\\pipe\\\\$($given.name)\"\nSet-VM -VM $vm -Notes");
edit("      const { code, stderr } = await this.#run(name, more, \"root\", \"exit 0\");\n", `      const { code, stderr, stdout } = await this.#run(name, more, "root", "exit 0");
      globalThis.saw?.(name, code, (stderr + stdout).trim().split("\\n").at(-1), await (look % 40 === 0 ? this.#state(more.vm) : ""));
`);
edit("    await this.#turnOn(more.vm);\n    const deadline", "    globalThis.turnedOn?.(name);\n    await this.#turnOn(more.vm);\n    const deadline");
writeFileSync(file, s);
const { HyperV } = await import(file);
const runtime = new HyperV(process.env.WORKENV_DRIVER_STATE + "\\hyperv", new URL("drivers/windows/guest/", W));
const from = new Map(), last = new Map(), consoles = new Map();
const at = (n) => ((Date.now() - from.get(n)) / 1000).toFixed(1);
globalThis.turnedOn = (n) => {
  from.set(n, Date.now()); consoles.set(n, "");
  const listen = () => { const c = net.connect("\\\\.\\pipe\\" + n); let open = false;
    c.on("connect", () => (open = true)); c.on("data", (d) => consoles.set(n, consoles.get(n) + String(d).replace(/\n/g, `\n[${at(n)}] `)));
    c.on("error", () => {}); c.on("close", () => { if (from.has(n)) setTimeout(listen, 200); }); };
  listen();
};
globalThis.saw = (n, code, said, state) => { const k = code + " " + said; if (last.get(n) !== k || (state && state !== "Running")) { last.set(n, k); console.log(n.slice(8, 14), at(n), k, state); } };
const until = Date.now() + 14 * 60_000; let bad = 0; const took = [];
async function one() {
  const name = "workenv-" + randomUUID().replaceAll("-", "");
  const t0 = Date.now();
  try {
    await runtime.create({ name, labels: { probe: "1" }, image: "docker.io/library/node:24-bookworm", arch: "amd64", cpus: 1, memoryMiB: 4096, network: "open", mounts: [], env: {}, script: "while :; do sleep 60; done", args: [] });
    const made = Date.now();
    await runtime.start(name);
    took.push((Date.now() - made) / 1000);
    console.log(name.slice(8, 14), "made", (made - t0) / 1000, "started", took.at(-1));
  } catch (e) {
    bad++; console.log(name.slice(8, 14), "FAILED", e.message, "\n" + (consoles.get(name) ?? "").slice(-9000));
  }
  if (took.length === 1 && !bad) console.log((consoles.get(name) ?? "").slice(-9000));
  from.delete(name);
  await runtime.remove(name).catch((e) => console.log("remove", e.message));
}
await one();
await Promise.all([1, 2].map(async () => { while (Date.now() < until) await one(); }));
console.log(`starts ${took.length} failed ${bad} times ${took.map(Math.round).sort((a, b) => a - b).join(" ")}`);
process.exit(0);
