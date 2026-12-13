import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { isWebConfigReadOnly, validateWebConfigValue } from "../codemini-web/shared/web-config-policy.js";
import { createWindowsSandboxSetup } from "../codemini-web/lib/windows-sandbox-setup.js";

globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
};

const { getSandboxModeOptions, getShellOptions, getSettingsOptions } = await import(
  "../codemini-web/client/src/lib/settings-options.js"
);

test("available sandbox modes can be re-enabled after selecting Off", () => {
  const unavailable = getSandboxModeOptions({
    availability: { backend: "none", confineAvailable: false },
  });
  assert.deepEqual(
    unavailable.map((option) => option.value),
    ["danger-full-access"],
  );
  assert.deepEqual(
    getSandboxModeOptions({ sandboxMode: "danger-full-access" }).map((option) => option.value),
    ["read-only", "workspace-write", "danger-full-access"],
  );

  const seatbelt = getSandboxModeOptions({
    availability: { backend: "os", osKind: "seatbelt", confineAvailable: true },
  });
  assert.ok(seatbelt.some((option) => option.value === "workspace-write"));
});

test("Windows keeps PowerShell for the OS sandbox and the host", () => {
  const sandboxed = getShellOptions({
    sandboxMode: "workspace-write",
    availability: { backend: "os", osKind: "windows-sandbox", confineAvailable: true, platform: "win32" },
  });
  assert.deepEqual(
    sandboxed.filter((option) => !option.disabled).map((option) => option.value),
    ["powershell"],
  );

  const hostShell = getShellOptions({
    sandboxMode: "workspace-write",
    availability: { backend: "none", confineAvailable: false, platform: "win32" },
  });
  assert.deepEqual(hostShell.map((option) => option.value), ["powershell"]);

  const unrestricted = getShellOptions({ sandboxMode: "danger-full-access" });
  assert.equal(unrestricted.some((option) => option.disabled), false);
});

test("the choice list receives the current sandbox mode", async () => {
  const source = await fs.readFile(
    new URL("../codemini-web/client/src/components/ConfigDialog.jsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /getSettingsOptions\(field\.optionsKey, \{ sandboxMode, availability, powerShellVersions \}\)/,
  );
});

test("Web settings save a supported shell without exposing other shell configuration", () => {
  assert.equal(isWebConfigReadOnly("shell.default"), false);
  assert.doesNotThrow(() => validateWebConfigValue("shell.default", "powershell"));
  assert.throws(() => validateWebConfigValue("shell.default", "cmd"), /must be bash or powershell/);
  assert.equal(isWebConfigReadOnly("shell.timeout_ms"), true);
  assert.equal(isWebConfigReadOnly("sandbox.image"), true);
});

test("Windows sandbox PowerShell choices can be saved by Web settings", () => {
  assert.equal(isWebConfigReadOnly("sandbox.powershell_version"), false);
  const powerShellVersions = [
    { value: "7", version: "7.7.0", source: "store" },
    { value: "5.1", version: "5.1.26100.10068", source: "windows" },
  ];
  const options = getSettingsOptions("sandboxPowerShellVersion", { powerShellVersions });
  const versions = options.map(({ value }) => value);
  assert.deepEqual(versions, ["auto", "7", "5.1"]);
  assert.equal(options[1].label, "PowerShell 7.7.0");
  assert.equal(options[2].label, "Windows PowerShell 5.1.26100.10068");
  assert.deepEqual(getSettingsOptions("sandboxPowerShellVersion"), []);
  assert.deepEqual(getSettingsOptions("sandboxPowerShellVersion", { powerShellVersions: powerShellVersions.slice(1) }), [options[2]]);
  for (const version of versions) {
    assert.doesNotThrow(() => validateWebConfigValue("sandbox.powershell_version", version));
  }
  assert.throws(() => validateWebConfigValue("sandbox.powershell_version", "6"), /must be auto or 7 or 5.1/);
});

const localSetupRequest = {
  socket: { remoteAddress: "127.0.0.1" },
  headers: { host: "localhost:3210", origin: "http://localhost:3210" },
};

test("Windows setup shares one install request and checks readiness after UAC", async () => {
  let ready = false;
  let installs = 0;
  let probeResets = 0;
  const install = Promise.withResolvers();
  const setup = createWindowsSandboxSetup({
    host: "127.0.0.1",
    platform: "win32",
    getBundledBinary: () => "bundled.exe",
    inspect: () => ({ ready }),
    resetProbe: () => { probeResets++; },
    install: async (binary) => {
      assert.equal(binary, "bundled.exe");
      installs++;
      await install.promise;
      ready = true;
      return { cancelled: false };
    },
  });
  assert.equal(setup.canInstall({}, localSetupRequest), true);
  const first = setup.run({}, localSetupRequest);
  const second = setup.run({}, localSetupRequest);
  assert.equal(installs, 1);
  install.resolve();
  assert.deepEqual(await first, { status: 200, body: { ok: true } });
  assert.deepEqual(await second, await first);
  assert.equal(probeResets, 1);
  assert.deepEqual(await setup.run({}, localSetupRequest), await first);
  assert.equal(installs, 1);
});

test("Windows setup requires a local same-origin request and remains retryable after UAC cancellation", async () => {
  let installs = 0;
  const options = {
    host: "127.0.0.1",
    platform: "win32",
    getBundledBinary: () => "bundled.exe",
    inspect: () => ({ ready: false }),
    resetProbe: () => {},
    install: async () => { installs++; return { cancelled: true }; },
  };
  const setup = createWindowsSandboxSetup(options);
  assert.equal((await setup.run({}, { ...localSetupRequest, headers: { ...localSetupRequest.headers, origin: "http://other" } })).status, 403);
  assert.equal((await setup.run({}, { ...localSetupRequest, socket: { remoteAddress: "192.0.2.1" } })).status, 403);
  assert.equal((await setup.run({ sandbox: { srt_win_path: "custom.exe" } }, localSetupRequest)).status, 403);
  assert.equal(createWindowsSandboxSetup({ ...options, host: "0.0.0.0" }).canInstall({}, localSetupRequest), false);
  assert.equal(createWindowsSandboxSetup({ ...options, platform: "linux" }).canInstall({}, localSetupRequest), false);
  assert.equal(installs, 0);
  assert.deepEqual(await setup.run({}, localSetupRequest), { status: 200, body: { cancelled: true } });
  assert.deepEqual(await setup.run({}, localSetupRequest), { status: 200, body: { cancelled: true } });
  assert.equal(installs, 2);
});
