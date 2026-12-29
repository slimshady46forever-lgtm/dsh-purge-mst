// [dsh-purge] Patch summary entry; the export is consistent with the original text of core.js verbatim.
import { PATCHES } from './prompt.mjs';
import { CODE_PATCHES } from './code.mjs';
import { ENGINE_PATCHES } from './engine.mjs';
import { NEW_TOOL_PATCHES } from './new-tools.mjs';
import { OPT_IN_PATCHES } from './opt-in.mjs';
import { STABILITY_PATCHES } from './stability.mjs';

export const ALL_PATCHES = [...PATCHES, ...CODE_PATCHES, ...ENGINE_PATCHES, ...NEW_TOOL_PATCHES, ...OPT_IN_PATCHES, ...STABILITY_PATCHES];

/** The same cleaning upgrade chain. Apply still presses ALL_PATCHES to print all, only the clean page/count display is combined into one line. */
export const PATCH_DISPLAY_GROUPS = {
  disclaimer: [1, 2, 3],
  approval_sentence: [5, 11, 12],
  desktop_update: [45, 46],
  // #85/#86 has been replaced by #90 (RESTORE NATIVE STEERING) and moved out of All PATCHES, which is not the only one in the world.
  // Keep grouping here will only leave dead id never to be killed, so delete.
  hang: [87, 88],
  hooks_deny: [30, 31],
  hooks_steer: [64, 65],
};
