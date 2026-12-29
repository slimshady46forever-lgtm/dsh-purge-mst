import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const read = (relative) => readFileSync(path.join(root, relative), "utf8");

/** Take a literal source span. Tests evaluate only these small pure helpers, never whole runtime modules. */
export function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) throw new Error(`Start marker not found: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end < 0) throw new Error(`End marker not found: ${endMarker}`);
  return source.slice(start, end).trim();
}
