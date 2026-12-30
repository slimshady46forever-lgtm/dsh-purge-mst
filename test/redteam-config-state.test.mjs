import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { RedteamStore, dispatch } from "../lib/redteam/store-core.js";
import { isPublicRedteamError } from "../lib/redteam/public-errors.js";
import {
  assignToolkitFolder,
  configPathOf,
  loadPlatformConfig,
  markEnvAdaptSkip,
  savePlatformConfig,
} from "../lib/redteam/platform-config.js";
import {
  DEFAULT_MAX_AGENTS,
  MAX_AGENTS_LIMIT,
  readSettings,
  saveMaxAgents,
  settingsPathOf,
  writeSettings,
} from "../lib/redteam/settings.js";
import { createRedteamApiHandler } from "../lib/redteam/ui.js";

const CONFIG_UNREADABLE = "Platform configuration could not be read.";
const CONFIG_REFUSED = "Platform configuration could not be read; refusing to overwrite the existing file.";
const CONFIG_SHAPE = "Platform configuration update must be an object.";
const TOOLS_SHAPE = "Tool paths must be an object with string values.";
const ENV_SHAPE = "Environment values must be an object with string values.";
const SETTINGS_REFUSED = "Settings could not be read; refusing to overwrite the existing file.";
const SETTINGS_SHAPE = "Settings update must be an object.";
const API_FAILURE = {
  ok: false,
  code: "redteam_operation_failed",
  error: "The red-team operation could not be completed.",
};
const CORRUPT_DOCUMENTS = [
  ['invalid JSON', '{"notes":"operator","env":{"FOFA_KEY":"secret"},'],
  ['truncated JSON', '{"notes":"operator"'],
  ['null', 'null'],
  ['array', '["operator"]'],
  ['string', '"operator"'],
  ['number', '42'],
];

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-round27-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  return dir;
}

function assertPublicError(action, message) {
  assert.throws(action, (error) => {
    assert.equal(isPublicRedteamError(error), true);
    assert.equal(error.message, message);
    return true;
  });
}

function operatorSeed() {
  return {
    version: 1,
    platform: "linux",
    toolkitDir: "/operator/tools",
    nucleiTemplatesDir: "/operator/templates",
    binDirs: ["/operator/bin", "/opt/redteam"],
    tools: { nmap: "/operator/bin/nmap", custom: "/opt/redteam/custom" },
    env: {
      FOFA_KEY: "operator-fofa",
      REDTEAM_VPS_HOST: "operator-vps.invalid",
      REDTEAM_VPS_KEY: "operator-vps-key",
      CUSTOM_ENV: "  keep surrounding spaces  ",
    },
    notes: "Original operator notes",
    envAdaptSkip: false,
    envAdaptConfigured: true,
    updated_at: "2026-01-02T03:04:05.000Z",
  };
}

test("unreadable or non-object platform files are never overwritten by direct config writers", (t) => {
  for (const [label, raw] of CORRUPT_DOCUMENTS) {
    const root = temporaryDirectory(t);
    const file = configPathOf(root);
    const toolkit = path.join(root, "toolkit");
    fs.mkdirSync(toolkit);
    fs.writeFileSync(path.join(toolkit, "nmap.exe"), "test fixture");
    fs.writeFileSync(file, raw);

    const loaded = loadPlatformConfig(root);
    assert.equal(loaded.exists, true, label);
    assert.equal(loaded.error, CONFIG_UNREADABLE, label);
    assert.equal(loaded.notes, "", label);
    assert.deepEqual(loaded.env, { FOFA_KEY: "", REDTEAM_VPS_HOST: "", REDTEAM_VPS_KEY: "" }, label);

    const store = new RedteamStore(root);
    const beforeEntries = fs.readdirSync(root).sort();
    for (const action of [
      () => savePlatformConfig({ notes: "replacement" }, root),
      () => markEnvAdaptSkip(root, true),
      () => assignToolkitFolder(toolkit, root),
    ]) {
      assertPublicError(action, CONFIG_REFUSED);
      assert.equal(fs.readFileSync(file, "utf8"), raw, label);
      assert.deepEqual(fs.readdirSync(root).sort(), beforeEntries, label);
    }
    for (const request of [
      { op: "platformConfigSave", config: { notes: "replacement" } },
      { op: "platformAssignToolkit", dir: toolkit },
    ]) {
      assert.deepEqual(dispatch(store, request), { ok: false, error: CONFIG_REFUSED }, label);
      assert.equal(fs.readFileSync(file, "utf8"), raw, label);
      assert.deepEqual(fs.readdirSync(root).sort(), beforeEntries, label);
    }
  }
});

test("unreadable or non-object settings remain readable as fallback but every writer refuses them", (t) => {
  for (const [label, raw] of CORRUPT_DOCUMENTS) {
    const root = temporaryDirectory(t);
    const file = settingsPathOf(root);
    fs.writeFileSync(file, raw);
    assert.deepEqual(readSettings(root), {}, label);
    assertPublicError(() => writeSettings(root, { maxAgents: 5 }), SETTINGS_REFUSED);
    assertPublicError(() => saveMaxAgents(root, 5), SETTINGS_REFUSED);
    assert.equal(fs.readFileSync(file, "utf8"), raw, label);
    assert.deepEqual(fs.readdirSync(root), ["settings.json"], label);
  }
});

test("filesystem read errors remain fallback reads and refuse direct writers", (t) => {
  const configRoot = temporaryDirectory(t);
  const configFile = configPathOf(configRoot);
  fs.mkdirSync(configFile);
  const toolkit = path.join(configRoot, "toolkit");
  fs.mkdirSync(toolkit);
  const configEntries = fs.readdirSync(configRoot).sort();

  const loaded = loadPlatformConfig(configRoot);
  assert.equal(loaded.exists, true);
  assert.equal(loaded.error, CONFIG_UNREADABLE);
  for (const action of [
    () => savePlatformConfig({ notes: "replacement" }, configRoot),
    () => markEnvAdaptSkip(configRoot, true),
    () => assignToolkitFolder(toolkit, configRoot),
  ]) {
    assertPublicError(action, CONFIG_REFUSED);
  }
  assert.equal(fs.lstatSync(configFile).isDirectory(), true);
  assert.deepEqual(fs.readdirSync(configRoot).sort(), configEntries);

  const settingsRoot = temporaryDirectory(t);
  const settingsFile = settingsPathOf(settingsRoot);
  fs.mkdirSync(settingsFile);
  assert.deepEqual(readSettings(settingsRoot), {});
  assertPublicError(() => writeSettings(settingsRoot, { maxAgents: 5 }), SETTINGS_REFUSED);
  assertPublicError(() => saveMaxAgents(settingsRoot, 5), SETTINGS_REFUSED);
  assert.equal(fs.lstatSync(settingsFile).isDirectory(), true);
  assert.deepEqual(fs.readdirSync(settingsRoot), ["settings.json"]);
});

test("valid platform files ignore unsafe or non-string read entries and omit them on rewrite", (t) => {
  const root = temporaryDirectory(t);
  const file = configPathOf(root);
  const legacy = JSON.parse(
    '{"platform":"linux","notes":"Legacy notes","tools":{"__proto__":{"polluted":"yes"},"constructor":"changed","bad":7,"nmap":"/legacy/nmap"},"env":{"prototype":"changed","FOFA_KEY":"legacy-fofa","bad":false}}',
  );
  fs.writeFileSync(file, JSON.stringify(legacy, null, 2));

  const loaded = loadPlatformConfig(root);
  assert.equal(loaded.error, undefined);
  assert.equal(loaded.notes, "Legacy notes");
  assert.equal(loaded.tools.nmap, "/legacy/nmap");
  assert.equal(loaded.env.FOFA_KEY, "legacy-fofa");
  for (const key of ["__proto__", "constructor", "prototype", "bad"]) {
    assert.equal(Object.hasOwn(loaded.tools, key), false, `tools.${key}`);
    assert.equal(Object.hasOwn(loaded.env, key), false, `env.${key}`);
  }
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.FOFA_KEY, undefined);

  savePlatformConfig({ notes: "Rewritten safely" }, root);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.notes, "Rewritten safely");
  assert.equal(saved.tools.nmap, "/legacy/nmap");
  assert.equal(saved.env.FOFA_KEY, "legacy-fofa");
  for (const key of ["__proto__", "constructor", "prototype", "bad"]) {
    assert.equal(Object.hasOwn(saved.tools, key), false, `saved tools.${key}`);
    assert.equal(Object.hasOwn(saved.env, key), false, `saved env.${key}`);
  }
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.FOFA_KEY, undefined);
});

test("valid platform settings keep operator values across partial updates and reject ambiguous patches", (t) => {
  const root = temporaryDirectory(t);
  const file = configPathOf(root);
  const toolkit = path.join(root, "toolkit");
  fs.mkdirSync(toolkit);
  fs.writeFileSync(path.join(toolkit, "nmap.exe"), "test fixture");
  const seed = operatorSeed();
  fs.writeFileSync(file, JSON.stringify(seed, null, 2));

  const loaded = loadPlatformConfig(root);
  assert.equal(Object.hasOwn(loaded, "error"), false);
  assert.equal(loaded.error, undefined);
  assert.deepEqual(loaded.env, seed.env);
  assert.equal(loaded.tools.nmap, seed.tools.nmap);
  assert.equal(loaded.tools.custom, seed.tools.custom);
  assert.equal(Object.getPrototypeOf(loaded.tools), Object.prototype);
  assert.equal(Object.getPrototypeOf(loaded.env), Object.prototype);

  savePlatformConfig({ notes: "Updated notes" }, root);
  let saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.notes, "Updated notes");
  assert.equal(saved.platform, seed.platform);
  assert.equal(saved.toolkitDir, seed.toolkitDir);
  assert.equal(saved.nucleiTemplatesDir, seed.nucleiTemplatesDir);
  assert.deepEqual(saved.binDirs, seed.binDirs);
  assert.equal(saved.tools.nmap, seed.tools.nmap);
  assert.equal(saved.tools.custom, seed.tools.custom);
  assert.deepEqual(saved.env, seed.env);
  assert.equal(saved.envAdaptConfigured, true);
  assert.equal(saved.envAdaptSkip, false);

  savePlatformConfig({
    tools: { nmap: " /updated/nmap " },
    env: { FOFA_KEY: "updated-fofa", NEW_SETTING: "  retained spacing  " },
  }, root);
  saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.tools.nmap, "/updated/nmap");
  assert.equal(saved.tools.custom, seed.tools.custom);
  assert.deepEqual(saved.env, { ...seed.env, FOFA_KEY: "updated-fofa", NEW_SETTING: "  retained spacing  " });
  assert.equal(saved.notes, "Updated notes");

  markEnvAdaptSkip(root, true);
  saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.envAdaptSkip, true);
  assert.deepEqual(saved.env, { ...seed.env, FOFA_KEY: "updated-fofa", NEW_SETTING: "  retained spacing  " });

  const assigned = assignToolkitFolder(toolkit, root);
  assert.equal(assigned.ok, true);
  saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.envAdaptSkip, false);
  assert.equal(saved.envAdaptConfigured, true);
  assert.equal(saved.toolkitDir, toolkit);
  assert.equal(saved.tools.nmap, path.join(toolkit, "nmap.exe"));
  assert.equal(saved.tools.custom, seed.tools.custom);
  assert.ok(saved.binDirs.includes(toolkit));
  assert.deepEqual(saved.env, { ...seed.env, FOFA_KEY: "updated-fofa", NEW_SETTING: "  retained spacing  " });

  const baseline = fs.readFileSync(file);
  const invalid = [
    [null, CONFIG_SHAPE],
    [[], CONFIG_SHAPE],
    ["text", CONFIG_SHAPE],
    [42, CONFIG_SHAPE],
    [{ tools: ["nmap"] }, TOOLS_SHAPE],
    [{ tools: "nmap" }, TOOLS_SHAPE],
    [{ tools: null }, TOOLS_SHAPE],
    [{ tools: { nmap: 42 } }, TOOLS_SHAPE],
    [{ env: ["FOFA_KEY"] }, ENV_SHAPE],
    [{ env: "FOFA_KEY" }, ENV_SHAPE],
    [{ env: null }, ENV_SHAPE],
    [{ env: { FOFA_KEY: { value: "changed" } } }, ENV_SHAPE],
    [JSON.parse('{"tools":{"__proto__":{"polluted":"yes"}}}'), TOOLS_SHAPE],
    [JSON.parse('{"tools":{"constructor":"changed"}}'), TOOLS_SHAPE],
    [JSON.parse('{"env":{"__proto__":{"FOFA_KEY":"changed"}}}'), ENV_SHAPE],
    [JSON.parse('{"env":{"prototype":"changed"}}'), ENV_SHAPE],
  ];
  for (const [patch, message] of invalid) {
    assertPublicError(() => savePlatformConfig(patch, root), message);
    assert.deepEqual(fs.readFileSync(file), baseline);
    assert.equal(Object.prototype.polluted, undefined);
    assert.equal(Object.prototype.FOFA_KEY, undefined);
  }

  const store = new RedteamStore(root);
  assert.deepEqual(dispatch(store, { op: "platformConfigSave", config: { tools: ["nmap"] } }), { ok: false, error: TOOLS_SHAPE });
  assert.deepEqual(fs.readFileSync(file), baseline);
});

test("settings merge preserves custom keys and invalid updates cannot pollute or rewrite the file", (t) => {
  const root = temporaryDirectory(t);
  const file = settingsPathOf(root);
  assert.deepEqual(writeSettings(root, { maxAgents: 4, custom: { enabled: true } }), {
    maxAgents: 4,
    custom: { enabled: true },
  });
  assert.equal(saveMaxAgents(root, 99), MAX_AGENTS_LIMIT);
  assert.deepEqual(readSettings(root), { maxAgents: MAX_AGENTS_LIMIT, custom: { enabled: true } });
  assert.equal(saveMaxAgents(root, "not-a-number"), DEFAULT_MAX_AGENTS);
  assert.deepEqual(readSettings(root), { maxAgents: DEFAULT_MAX_AGENTS, custom: { enabled: true } });

  const baseline = fs.readFileSync(file);
  for (const patch of [null, [], "text", 42, true]) {
    assertPublicError(() => writeSettings(root, patch), SETTINGS_SHAPE);
    assert.deepEqual(fs.readFileSync(file), baseline);
  }
  for (const patch of [
    JSON.parse('{"__proto__":{"polluted":"yes"}}'),
    JSON.parse('{"constructor":"changed"}'),
    { prototype: "changed" },
  ]) {
    assertPublicError(() => writeSettings(root, patch), SETTINGS_SHAPE);
    assert.deepEqual(fs.readFileSync(file), baseline);
    assert.equal(Object.prototype.polluted, undefined);
  }

  fs.writeFileSync(file, '{"maxAgents":4,"__proto__":{"polluted":"yes"}}');
  assertPublicError(() => writeSettings(root, { maxAgents: 6 }), SETTINGS_REFUSED);
  assert.equal(fs.readFileSync(file, "utf8"), '{"maxAgents":4,"__proto__":{"polluted":"yes"}}');
  assert.equal(Object.prototype.polluted, undefined);
});

test("mounted workbench API returns fixed failures and leaves corrupt files byte-for-byte intact", async (t) => {
  const parent = temporaryDirectory(t);
  const redteamRoot = path.join(parent, "redteam");
  const toolkit = path.join(parent, "toolkit");
  fs.mkdirSync(redteamRoot);
  fs.mkdirSync(toolkit);
  fs.writeFileSync(path.join(toolkit, "nmap.exe"), "test fixture");
  const configFile = configPathOf(redteamRoot);
  const settingsFile = settingsPathOf(redteamRoot);
  const rawConfig = '{"env":{"FOFA_KEY":"private-config-secret"},"notes":';
  const rawSettings = '["private-settings-secret"]';
  fs.writeFileSync(configFile, rawConfig);
  fs.writeFileSync(settingsFile, rawSettings);

  const store = new RedteamStore(redteamRoot);
  const connection = {
    trustedHosts: [],
    admit() { return { peer: { principal: { kind: "owner" } } }; },
  };
  const ctx = {
    baseUrl: pathToFileURL(parent).href,
    redteam: store,
    webServer: { host: "127.0.0.1" },
    get(name) {
      if (name === "connection") return connection;
      return undefined;
    },
  };
  const handler = createRedteamApiHandler(ctx, store);
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(599, { "content-type": "text/plain" });
      if (!res.writableEnded) res.end("unhandled configuration handler failure");
      else res.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const call = (payload) => new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path: "/redteam/api",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode, headers: res.headers, raw, json: JSON.parse(raw) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });

  for (const payload of [
    { op: "platformConfigSave", config: { notes: "replacement" } },
    { op: "platformEnvAdaptSkip", skip: true },
    { op: "platformAssignToolkit", dir: toolkit },
    { op: "setAgentsMax", max: 7 },
  ]) {
    const response = await call(payload);
    assert.equal(response.status, 500, payload.op);
    assert.equal(response.headers["cache-control"], "no-store", payload.op);
    assert.deepEqual(response.json, API_FAILURE, payload.op);
    for (const secret of [parent, redteamRoot, toolkit, "private-config-secret", "private-settings-secret"]) {
      assert.equal(response.raw.includes(secret), false, `${payload.op} leaked diagnostic`);
    }
    assert.equal(fs.readFileSync(configFile, "utf8"), rawConfig, payload.op);
    assert.equal(fs.readFileSync(settingsFile, "utf8"), rawSettings, payload.op);
  }

  fs.writeFileSync(configFile, JSON.stringify({ notes: "repaired", env: { FOFA_KEY: "operator" } }));
  fs.writeFileSync(settingsFile, JSON.stringify({ maxAgents: 4, custom: "keep" }));
  const configSaved = await call({ op: "platformConfigSave", config: { notes: "updated" } });
  assert.equal(configSaved.status, 200);
  assert.equal(configSaved.json.ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, "utf8")).env, {
    FOFA_KEY: "operator",
    REDTEAM_VPS_HOST: "",
    REDTEAM_VPS_KEY: "",
  });
  assert.equal(JSON.parse(fs.readFileSync(configFile, "utf8")).notes, "updated");
  const agentsSaved = await call({ op: "setAgentsMax", max: 7 });
  assert.equal(agentsSaved.status, 200);
  assert.equal(agentsSaved.json.ok, true);
  assert.equal(agentsSaved.json.max, 7);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")), { maxAgents: 7, custom: "keep" });
});
