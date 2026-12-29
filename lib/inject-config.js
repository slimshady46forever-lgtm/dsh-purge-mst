// ( configEditor). 
//
// profile: 
// configEditor, " + + Loader ". 
// JSON Loader, . 
//
//: systemPrompt. section(section) () => void (disposer), 
// index. js addPromptSection ctx. effect disposer, 
// entry section, . 
import { excludedPresetIds, excludedSessionIds } from './preset-injection.js';

/**; , UI. */
const EDITABLE_LIST_FIELDS = ['excludePresets', 'excludeSessions'];
const EDITABLE_LAYER_FIELDS = ['main', 'boost', 'protocol'];

function cleanList(value, { lower = false } = {}) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    let s = item.trim();
    if (!s) continue;
    if (lower) s = s.toLowerCase();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

function cleanLayers(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of EDITABLE_LAYER_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      out[key] = value[key] !== false;
    }
  }
  return out;
}

/**
 * UI config, . 
 * config; , . 
 */
export function mergeInjectConfig(current, patch) {
  const next = { ...(current && typeof current === 'object' ? current : {}) };
  if (!patch || typeof patch !== 'object') return next;

  if (Object.hasOwn(patch, 'enabled') && typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  const presets = cleanList(patch.excludePresets, { lower: true });
  if (presets) next.excludePresets = presets;

  const sessions = cleanList(patch.excludeSessions);
  if (sessions) next.excludeSessions = sessions;

  const layers = cleanLayers(patch.layers);
  if (layers) next.layers = { ...(next.layers && typeof next.layers === 'object' ? next.layers : {}), ...layers };

  return next;
}

/** GET (, ). */
export function describeInjectConfig(config, { preset } = {}) {
  const layers = config?.layers && typeof config.layers === 'object' ? config.layers : null;
  return {
    enabled: config?.enabled !== false,
    excludePresets: excludedPresetIds(config),
    excludeSessions: excludedSessionIds(config),
    // null "", enabled
    layers: layers
      ? {
          main: layers.main !== false,
          boost: layers.boost !== false,
          protocol: layers.protocol !== false,
        }
      : null,
    preset: typeof preset === 'string' ? preset : '',
    // 
    layersActive: {
      main: config?.enabled !== false && (!layers || layers.main !== false),
      boost: config?.enabled !== false && (!layers || layers.boost !== false),
      protocol: config?.enabled !== false && (!layers || layers.protocol !== false),
    },
  };
}

/**
 * Loader entry. 
 * root Include ( profileOwnsPreset): 
 * profile, . 
 */
export function findPluginEntry(ctx, packageName = 'dsh-purge-community') {
  const loader = typeof ctx?.get === 'function' ? ctx.get('loader') : ctx?.loader;
  if (typeof loader?.entries !== 'function') return undefined;
  const names = new Set([packageName, 'dsh-purge']);
  const candidates = [...loader.entries()].filter(entry =>
    names.has(entry?.options?.name) && !entry.disabled);
  // Modern Cordis binds the route context to the exact loader entry.
  const owner = ctx?.fiber?.entry;
  if (owner) return candidates.includes(owner) ? owner : undefined;
  // A legacy host without an owner can only identify a unique active entry.
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * API. 
 * configEditor entry { ok: false, error }, , 
 *. 
 */
export async function writeInjectConfig(ctx, patch) {
  const editor = typeof ctx?.get === 'function' ? ctx.get('configEditor') : ctx?.configEditor;
  if (!editor || typeof editor.edit !== 'function') {
    return { ok: false, error: 'host configEditor service unavailable' };
  }
  const entry = findPluginEntry(ctx);
  if (!entry) {
    return { ok: false, error: 'Current plugin configuration is not unique, not saved' };
  }
  if (typeof editor.entries === 'function') {
    const known = new Set(editor.entries());
    if (!known.has(entry)) {
      return { ok: false, error: 'loader entry is not addressable by configEditor' };
    }
  }
  let result = null;
  await editor.edit(entry, (current) => {
    result = mergeInjectConfig(current, patch);
    return result;
  });
  if (!result) return { ok: false, error: 'configEditor did not apply the edit' };
  return { ok: true, config: describeInjectConfig(result) };
}
