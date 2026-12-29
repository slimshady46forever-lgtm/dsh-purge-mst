import { prepareWindowsUpgrade } from "./desktop-runtime.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

// Missing/quarantined update components must stop the handoff before quit.
export function verifyUpdateHelpers(files) {
  for (const file of files) {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || !stat.size) throw Error("empty or non-regular file");
      fs.accessSync(file, fs.constants.R_OK);
    } catch (cause) {
      throw Error("Official update components are missing or unreadable " + file + ". The handover has been stopped. Please check the integrity of the plug-in and the isolation record of the security software. original error " + cause.message, {cause});
    }
  }
}

// All executable and release metadata come from the update that the host confirmed.
export async function handoffOfficialInstaller(owner, exe, home) {
  const download = owner.updater.downloadedUpdateHelper;
  const version = owner.candidate;
  const installer = owner.updater.installerPath;
  const sha512 = download?.fileInfo?.info?.sha512;
  if (!installer || !path.isAbsolute(installer) || download?.file !== installer ||
      !version || download.versionInfo?.version !== version || !/^[A-Za-z0-9+/]{86}==$/.test(sha512 ?? "")) {
    throw new Error("The official updateer lacks a confirmed installation package, version or SHA512. Please recheck and download updates.");
  }
  prepareWindowsUpgrade(path.join(path.dirname(exe), "resources"));
  if (download.packageFile || download.downloadedFileInfo?.isAdminRightsRequired) {
    // The vendor updater owns split packages and elevation.
    owner.updater.quitAndInstall(true, false);
    return false;
  }
  const logDir = path.join(home, "logs", "official-installer");
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(fs.mkdtempSync(path.join(logDir, "update-")), "result.jsonl");
  const script = fileURLToPath(new URL("./official-installer.ps1", import.meta.url));
  const shell = path.join(process.env.SystemRoot, "System32", "wscript.exe");
  const launcher = fileURLToPath(new URL("./official-installer-launch.jsw", import.meta.url));
  verifyUpdateHelpers([launcher, script]);
  const child = spawn(shell, ["//B", "//nologo", "//E:JScript", launcher], {
    cwd: os.tmpdir(), windowsHide: true, detached: true, stdio: "ignore",
    env: { ...process.env, DSH_UPDATE_WORKER: script, DSH_UPDATE_EXE: exe, DSH_UPDATE_FILE: installer,
      DSH_UPDATE_VERSION: version, DSH_UPDATE_HASH: sha512, DSH_UPDATE_LOG: log, DSH_UPDATE_PARENT: String(process.pid) },
  });
  let launchError;
  child.once("error", error => { launchError = error; });
  child.unref();
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (fs.existsSync(log)) {
      const content = fs.readFileSync(log, "utf8");
      // Only complete records are published to the coordinator.
      const last = content.split(/\r?\n/).slice(0, -1).at(-1);
      if (last) {
        const state = JSON.parse(last);
        if (state.phase === "failed") throw new Error(state.detail + " (" + log + ")");
        if (state.phase === "waiting-for-exit") {
          fs.writeFileSync(log + ".confirmed", "", {flag: "wx"});
          return true;
        }
      }
    }
    if (child.exitCode !== null || child.signalCode) {
      verifyUpdateHelpers([launcher, script]);
      throw new Error(`The official installor hand-over assistant left early.${child.exitCode ?? child.signalCode}I’m not sure. Please check. ${log}and check ${launcher} Protecting history.`);
    }
    await delay(150);
  }
  throw new Error("The official installation package is overtime. " + log);
}
