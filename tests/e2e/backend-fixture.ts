import { test as base, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { basename, resolve } from "node:path";

// Each real-backend journey owns a fresh in-memory database, inbox, inventory and
// rate-limit partitions. Security limits remain exactly as configured by the API.
export const test = base.extend<{ isolatedBackend: void }>({
  isolatedBackend: [async ({}, use, info) => {
    const ready = "http://127.0.0.1:5199/harness/ready";
    const occupied = await fetch(ready, { signal: AbortSignal.timeout(500) }).then(() => true, () => false);
    if (occupied) throw new Error("Port 5199 is already serving a manually started harness. Stop that harness before running the isolated E2E suite.");
    const log = createWriteStream(info.outputPath("api-harness.log"));
    const child = spawn("dotnet", [resolve("tests/ApiHarness/bin/Release/net10.0/ApiHarness.dll")], {
      cwd: process.cwd(), windowsHide: true,
      env: { ...process.env, IGES_GOOGLE_AUTH_TESTS: "1", IGES_EMAIL_VERIFICATION_TESTS: basename(info.file) === "verification-backend.spec.ts" ? "1" : "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout!.pipe(log, { end: false });
    child.stderr!.pipe(log, { end: false });
    let launchError: Error | undefined;
    child.on("error", error => { launchError = error; });
    const closed = new Promise<void>(resolveClose => child.once("close", () => resolveClose()));
    try {
      let started = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        if (launchError) throw launchError;
        if (child.exitCode !== null) throw new Error("The isolated API harness exited during setup. See api-harness.log.");
        started = await fetch(ready, { signal: AbortSignal.timeout(500) }).then(response => response.ok, () => false);
        if (started) break;
        await new Promise(resolveWait => setTimeout(resolveWait, 200));
      }
      if (!started) throw new Error("The isolated API harness did not become ready. See api-harness.log.");
      await use();
    } finally {
      if (child.exitCode === null) child.kill();
      await closed;
      log.end();
    }
  }, { auto: true }],
});
export { expect };
