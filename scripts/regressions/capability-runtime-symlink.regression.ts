import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureCapabilityRuntimeModuleResolution } from "../../packages/server/src/services/capability-packages/capability-module-runtime.service.js";

const root = await mkdtemp(join(tmpdir(), "marinara-capability-runtime-symlink-"));
const dataDir = join(root, "data");
const packageRoot = join(dataDir, "capability-packages");
const link = join(packageRoot, "node_modules");
const hostNodeModules = join(root, "host-node-modules");
const missingNodeModules = join(root, "missing-node-modules");
const linkType = process.platform === "win32" ? "junction" : "dir";

try {
  await mkdir(hostNodeModules, { recursive: true });
  await writeFile(join(hostNodeModules, "host-dependency.js"), "export {};\n");

  await ensureCapabilityRuntimeModuleResolution(dataDir, hostNodeModules);
  assert.equal(await realpath(link), await realpath(hostNodeModules), "An absent runtime link should be created");
  const validLinkIdentity = (await lstat(link)).ino;
  const hostIdentity = (await lstat(hostNodeModules)).ino;

  await ensureCapabilityRuntimeModuleResolution(dataDir, hostNodeModules);
  assert.equal((await lstat(link)).ino, validLinkIdentity, "A valid runtime link should be reused");
  assert.equal((await lstat(hostNodeModules)).ino, hostIdentity, "The host dependency directory must be untouched");

  await unlink(link);
  await symlink(missingNodeModules, link, linkType);
  await ensureCapabilityRuntimeModuleResolution(dataDir, hostNodeModules);
  assert.equal(await realpath(link), await realpath(hostNodeModules), "A dangling runtime link should be repaired");

  await unlink(link);
  await mkdir(link);
  await writeFile(join(link, "user-owned.txt"), "preserve me\n");
  await ensureCapabilityRuntimeModuleResolution(dataDir, hostNodeModules);
  assert.equal((await lstat(link)).isDirectory(), true, "A conflicting directory must remain in place");
  assert.equal(await readFile(join(link, "user-owned.txt"), "utf8"), "preserve me\n");
  assert.equal((await lstat(hostNodeModules)).ino, hostIdentity, "Conflicts must not replace host dependencies");

  console.info("Capability runtime symlink regressions passed.");
} finally {
  await rm(root, { recursive: true, force: true });
}
