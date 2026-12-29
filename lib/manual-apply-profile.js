import { desktopResourcesForHost, resolveProfile } from "./instance.js";
import { detectSurface } from "./surface.js";

// A bundled CLI may run a Web session in an Electron process. Resolve the
// same profile as Maintenance before desktop cleanup, extraction or backup.
export function manualApplyProfileError(state, options = {}) {
  const caller = detectSurface(options);
  const desktop = state.surface === "desktop" || desktopResourcesForHost(state.ai_base);
  if (!desktop && caller !== "desktop") return "";
  if (state.surface === "web" && caller === "desktop")
    return "The desktop process is inconsistent with the web target and has been stopped. Please check the host entry.";
  if (caller !== "desktop")
    return "The current process is not a desktop host and has blocked writes to the desktop installation. Please operate in the corresponding desktop instance.";
  let profile;
  try {
    profile = resolveProfile(state.dsh_home, options);
  } catch (error) {
    return "Could not confirm desktop application target, not write to desktop installation." + error.message;
  }
  if (/^(web|tui|headless)$/i.test(profile.name))
    return "Current profile is " + profile.name + ", the installation to the desktop has been stopped for writing. Check the access and DSH PROFILE.";
  return "";
}
