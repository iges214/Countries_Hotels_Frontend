import { execFile } from "node:child_process";
import { promisify } from "node:util";

export default async function setup() {
  // Build once per suite, then real-backend fixtures launch the compiled bridge.
  // A missing SDK/sibling backend or a build failure must fail setup, never skip.
  await promisify(execFile)("dotnet", ["build", "tests/ApiHarness/ApiHarness.csproj", "--configuration", "Release", "--disable-build-servers", "-m:1"],
    { cwd: process.cwd(), windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}
