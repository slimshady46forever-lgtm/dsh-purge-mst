import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRedteamApiHandler } from "../lib/redteam/ui.js";

const DISABLED_CODE = "redteam_update_disabled";
const DISABLED_MESSAGE = "Automatic updates are not available in this private preview. Update from a trusted source checkout or package, then restart DeepSeek Harness manually.";
const CHECK_FAILED = "The latest version could not be checked.";

function temporaryProfile(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "dsh-round22-private-profile-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
  const plugin = options.plugin || {
    name: "dsh-purge-community",
    version: "1.7.33-dsh021-en.5",
    homepage: "https://github.com/example/dsh-purge",
    description: "owner-only installed plugin",
  };
  if (options.declared !== false) {
    writeFileSync(join(root, "package.json"), JSON.stringify({
      dependencies: { [plugin.name]: plugin.version },
    }));
  }
  const services = options.services || {};
  const connection = {
    trustedHosts: [],
    admit() { return { peer: { principal: { kind: "owner" } } }; },
  };
  const ctx = {
    baseUrl: pathToFileURL(root).href,
    redteam: { root: join(root, "redteam"), plugin },
    webServer: { host: "127.0.0.1" },
    get(name) {
      if (name === "connection") return connection;
      if (Object.hasOwn(services, name)) return services[name];
      return undefined;
    },
  };
  return { root, ctx };
}

async function withUpdateApi(t, ctx, updateDeps, run) {
  const handler = createRedteamApiHandler(ctx, ctx.redteam, { updateDeps });
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(599, { "content-type": "text/plain" });
      if (!res.writableEnded) res.end("unhandled update handler failure");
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
  const call = (request) => new Promise((resolve, reject) => {
    const body = JSON.stringify(request);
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
  return run(call);
}

function assertNoRawDiagnostics(response, forbidden) {
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
  for (const value of forbidden) {
    assert.equal(response.raw.includes(value), false, `response leaked ${value}`);
    assert.equal(response.raw.includes(JSON.stringify(value).slice(1, -1)), false, `JSON response leaked ${value}`);
  }
}

test("updateApply is a fixed, side-effect-free refusal that ignores targets and never invokes update dependencies", async (t) => {
  const { root, ctx } = temporaryProfile(t);
  let touches = 0;
  const deps = {
    runCommand() { touches += 1; throw new Error("ROUND22_PRIVATE_COMMAND MUST NOT RUN"); },
    fetchGithub() { touches += 1; throw new Error("ROUND22_PRIVATE_NETWORK MUST NOT RUN"); },
  };
  const before = readdirSync(root, { recursive: true }).sort();
  await withUpdateApi(t, ctx, deps, async (call) => {
    for (const target of [undefined, "9.8.7", "1.2.3; ROUND22_PRIVATE_TARGET", "file:C:\\private\\package.tgz"]) {
      const response = await call({ op: "updateApply", target });
      assert.equal(response.status, 200);
      assert.deepEqual(response.json, {
        ok: false,
        code: DISABLED_CODE,
        error: DISABLED_MESSAGE,
        current: "1.7.33-dsh021-en.5",
        installed: false,
        restarting: false,
      });
      assert.equal(Object.hasOwn(response.json, "restart"), false);
      assert.equal(Object.hasOwn(response.json, "blockers"), false);
      assertNoRawDiagnostics(response, [
        "ROUND22_PRIVATE_TARGET", "ROUND22_PRIVATE_COMMAND", "ROUND22_PRIVATE_NETWORK", root,
      ]);
    }
  });
  assert.equal(touches, 0);
  assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before);
  assert.deepEqual(before, ["package.json"]);
});

test("version and updateCheck replace subprocess and GitHub diagnostics with fixed text and omit install paths", async (t) => {
  const { root, ctx } = temporaryProfile(t);
  const calls = [];
  const deps = {
    async runCommand(...args) {
      calls.push(["run", args]);
      return {
        code: 1,
        stdout: "ROUND22_PRIVATE_STDOUT C:\\private\\registry token",
        stderr: "ROUND22_PRIVATE_STDERR npm ERR! unexpected host detail",
      };
    },
    async fetchGithub(url) {
      calls.push(["fetch", url]);
      return { ok: false, error: "ROUND22_PRIVATE_NETWORK getaddrinfo ENOTFOUND private.invalid", data: [{ name: "ROUND22_PRIVATE_DATA" }] };
    },
  };
  await withUpdateApi(t, ctx, deps, async (call) => {
    const version = await call({ op: "version" });
    assert.equal(version.status, 200);
    assert.deepEqual(version.json, {
      ok: true,
      current: "1.7.33-dsh021-en.5",
      plugin: { name: "dsh-purge-community", version: "1.7.33-dsh021-en.5" },
      install: { mode: "package", packageManager: "npm" },
      latest: null,
      updateAvailable: false,
      localAhead: false,
      check_error: CHECK_FAILED,
      blockers: [DISABLED_MESSAGE],
      notes: [],
      running_agents: [],
    });
    assertNoRawDiagnostics(version, ["ROUND22_PRIVATE", root, "npm ERR!", "ENOTFOUND", "token"]);

    const checked = await call({ op: "updateCheck" });
    assert.equal(checked.status, 200);
    assert.deepEqual(checked.json, {
      ok: false,
      code: "update_check_failed",
      error: CHECK_FAILED,
      current: "1.7.33-dsh021-en.5",
      install: { mode: "package" },
    });
    assertNoRawDiagnostics(checked, ["ROUND22_PRIVATE", root, "npm ERR!", "ENOTFOUND", "token"]);
  });
  assert.deepEqual(calls.map(([kind]) => kind), ["run", "fetch", "run", "fetch"]);
  assert.equal(calls[1][1], "https://api.github.com/repos/example/dsh-purge/tags?per_page=50");
  assert.equal(calls[0][1][0], "npm");
  assert.deepEqual(calls[0][1][1], ["view", "dsh-purge-community", "version", "--json"]);
  assert.equal(typeof calls[0][1][2], "object");
});

test("a throwing registry lookup still returns the fixed failure without exposing error text", async (t) => {
  const { root, ctx } = temporaryProfile(t);
  let calls = 0;
  const deps = {
    async runCommand() {
      calls += 1;
      throw new Error(`ROUND22_PRIVATE_RUN_THROW ${root} token=ROUND22_PRIVATE_TOKEN`);
    },
    async fetchGithub() {
      calls += 1;
      throw new Error(`ROUND22_PRIVATE_FETCH_THROW ${root} socket=ROUND22_PRIVATE_SOCKET`);
    },
  };
  await withUpdateApi(t, ctx, deps, async (call) => {
    const result = await call({ op: "updateCheck" });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, {
      ok: false,
      code: "update_check_failed",
      error: CHECK_FAILED,
      current: "1.7.33-dsh021-en.5",
      install: { mode: "package" },
    });
    assertNoRawDiagnostics(result, [
      "ROUND22_PRIVATE", "ROUND22_PRIVATE_TOKEN", "ROUND22_PRIVATE_SOCKET", root, "Error", "throw",
    ]);
  });
  assert.equal(calls, 2);
});

test("registry stdout is returned only when its last value is a version, including pnpm profiles", async (t) => {
  {
    const { root, ctx } = temporaryProfile(t);
    writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const calls = [];
    const deps = {
      async runCommand(...args) {
        calls.push(args);
        return { code: 0, stdout: 'ROUND22_PRIVATE_STDOUT\n"v12.13.14"\n', stderr: "ROUND22_PRIVATE_STDERR" };
      },
      async fetchGithub() { throw new Error("ROUND22_PRIVATE_NETWORK MUST NOT RUN"); },
    };
    await withUpdateApi(t, ctx, deps, async (call) => {
      const checked = await call({ op: "updateCheck" });
      assert.equal(checked.status, 200);
      assert.deepEqual(checked.json, {
        ok: true,
        current: "1.7.33-dsh021-en.5",
        latest: "12.13.14",
        updateAvailable: true,
        localAhead: false,
        install: { mode: "package", packageManager: "pnpm" },
        blockers: [DISABLED_MESSAGE],
        notes: [],
        running_agents: [],
      });
      assertNoRawDiagnostics(checked, ["ROUND22_PRIVATE", root, "v12.13.14"]);
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "pnpm");
    assert.deepEqual(calls[0][1], ["view", "dsh-purge-community", "version", "--json"]);
  }
  {
    const { root, ctx } = temporaryProfile(t);
    let fetches = 0;
    const deps = {
      async runCommand() {
        return { code: 0, stdout: "ROUND22_PRIVATE_STDOUT\nnot-a-version-ROUND22_PRIVATE_LATEST\n", stderr: "ROUND22_PRIVATE_STDERR" };
      },
      async fetchGithub() {
        fetches += 1;
        return { ok: true, data: [{ name: "v9.8.7-ROUND22_PRIVATE_TAG" }, { name: "v10.0.0-beta.1" }] };
      },
    };
    await withUpdateApi(t, ctx, deps, async (call) => {
      const checked = await call({ op: "updateCheck" });
      assert.equal(checked.status, 200);
      assert.deepEqual(checked.json, {
        ok: false,
        code: "update_check_failed",
        error: CHECK_FAILED,
        current: "1.7.33-dsh021-en.5",
        install: { mode: "package" },
      });
      assertNoRawDiagnostics(checked, ["ROUND22_PRIVATE", root, "not-a-version", "beta"]);
    });
    assert.equal(fetches, 1);
  }
});

test("read-only version checks still work through the GitHub fallback and produce clean, path-free results", async (t) => {
  const { root, ctx } = temporaryProfile(t);
  const deps = {
    async runCommand() {
      return { code: 1, stdout: "ROUND22_PRIVATE_STDOUT", stderr: "ROUND22_PRIVATE_STDERR" };
    },
    async fetchGithub(url) {
      assert.equal(url, "https://api.github.com/repos/example/dsh-purge/tags?per_page=50");
      return {
        ok: true,
        data: [{ name: "not-a-version-ROUND22_PRIVATE_TAG" }, { name: "v9.8.7" }, { name: "9.8.6" }, { name: "v10.0.0-beta.1" }],
      };
    },
  };
  await withUpdateApi(t, ctx, deps, async (call) => {
    const checked = await call({ op: "updateCheck" });
    assert.equal(checked.status, 200);
    assert.deepEqual(checked.json, {
      ok: true,
      current: "1.7.33-dsh021-en.5",
      latest: "9.8.7",
      updateAvailable: true,
      localAhead: false,
      install: { mode: "package", packageManager: "npm" },
      blockers: [DISABLED_MESSAGE],
      notes: [],
      running_agents: [],
    });
    assertNoRawDiagnostics(checked, ["ROUND22_PRIVATE", root, "not-a-version", "beta"]);

    ctx.redteam.plugin.version = "9.9.0";
    const newerLocal = await call({ op: "updateCheck" });
    assert.equal(newerLocal.json.ok, true);
    assert.equal(newerLocal.json.current, "9.9.0");
    assert.equal(newerLocal.json.latest, "9.8.7");
    assert.equal(newerLocal.json.updateAvailable, false);
    assert.equal(newerLocal.json.localAhead, true);
    assert.deepEqual(newerLocal.json.notes, [
      "9.9.0 is newer than the latest published version 9.8.7; this machine is running an unpublished build.",
    ]);
    assert.deepEqual(newerLocal.json.blockers, [DISABLED_MESSAGE]);
    assert.equal(Object.hasOwn(newerLocal.json.install, "dir"), false);
    assertNoRawDiagnostics(newerLocal, ["ROUND22_PRIVATE", root]);
  });
});

test("source-linked installs keep version checks offline with clear notes and running-agent warnings", async (t) => {
  const services = {
    sessions: { list() { return [{ id: "root-session", header: {} }]; } },
    subagents: { async listChildren(id) { assert.equal(id, "root-session"); return [{ id: "child-1", kind: "child", activity: "running", label: "worker" }]; } },
  };
  const { root, ctx } = temporaryProfile(t, { declared: false, services });
  let touches = 0;
  const deps = {
    runCommand() { touches += 1; return { code: 0, stdout: "ROUND22_PRIVATE_DEV_SHOULD_NOT_RUN" }; },
    fetchGithub() { touches += 1; return { ok: true, data: [{ name: "v99.0.0" }] }; },
  };
  await withUpdateApi(t, ctx, deps, async (call) => {
    const version = await call({ op: "version" });
    assert.equal(version.status, 200);
    assert.deepEqual(version.json, {
      ok: true,
      current: "1.7.33-dsh021-en.5",
      plugin: { name: "dsh-purge-community", version: "1.7.33-dsh021-en.5" },
      install: { mode: "dev", packageManager: "npm" },
      latest: null,
      updateAvailable: false,
      localAhead: false,
      blockers: [
        DISABLED_MESSAGE,
        "1 running agent(s) will be interrupted by a manual restart. Wait for them to finish before restarting DeepSeek Harness.",
      ],
      notes: ["This installation is linked to a source checkout. Update it from that checkout, rebuild if needed, then restart DeepSeek Harness manually."],
      running_agents: [{ session: "root-session", label: "worker" }],
    });
    assert.equal(Object.hasOwn(version.json, "check_error"), false);
    assert.equal(Object.hasOwn(version.json.install, "dir"), false);
    assert.equal(Object.hasOwn(version.json.install, "declared"), false);
    assertNoRawDiagnostics(version, ["ROUND22_PRIVATE", root, "仓库", "智能体", "I don’t know", "有 "]);

    const applied = await call({ op: "updateApply", target: "99.0.0" });
    assert.equal(applied.status, 200);
    assert.deepEqual(applied.json, {
      ok: false,
      code: DISABLED_CODE,
      error: DISABLED_MESSAGE,
      current: "1.7.33-dsh021-en.5",
      installed: false,
      restarting: false,
    });
    const after = readdirSync(root, { recursive: true }).sort();
    assert.equal(after.some((entry) => /update\.log|restart/i.test(entry)), false);
  });
  assert.equal(touches, 0);
});

test("version lookups reject unsafe installed package identities before running a package manager", async (t) => {
  for (const name of [
    "ROUND22_PRIVATE_PACKAGE && calc.exe",
    "-ROUND22_PRIVATE_FLAG",
    "@scope/",
    "name\nROUND22_PRIVATE_LINE",
    `@scope/${"a".repeat(210)}`,
    42,
  ]) {
    await t.test(String(name).replace(/[^a-z0-9]/gi, "_").slice(0, 36), async (t) => {
      const { ctx, root } = temporaryProfile(t, {
        declared: false,
        plugin: { name, version: "1.7.33-dsh021-en.5", homepage: "https://github.com/example/dsh-purge" },
      });
      let touches = 0;
      const deps = {
        runCommand() { touches += 1; throw new Error("ROUND22_PRIVATE_COMMAND MUST NOT RUN"); },
        fetchGithub() { touches += 1; throw new Error("ROUND22_PRIVATE_NETWORK MUST NOT RUN"); },
      };
      await withUpdateApi(t, ctx, deps, async (call) => {
        for (const op of ["version", "updateCheck"]) {
          const response = await call({ op });
          assert.equal(response.status, 200);
          assert.deepEqual(response.json, {
            ok: false,
            code: "invalid_package_identity",
            error: "The installed plugin identity is not a valid package name, so version checks are unavailable.",
          });
          assertNoRawDiagnostics(response, ["ROUND22_PRIVATE", root, "calc.exe", "scope"]);
        }
      });
      assert.equal(touches, 0);
    });
  }
});
