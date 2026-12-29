// Source archives have no node_modules. Only annotate a missing direct dependency.
try {
  import.meta.resolve("yaml");
} catch (error) {
  if (error.code === "ERR_MODULE_NOT_FOUND") {
    error.message += "\n source code installation is missing yaml. Please run npm ci --omit=dev --ignore-scripts in the plug-in source code root directory (including package-lock.json).";
  }
  throw error;
}
export const { parseDocument, isMap, isSeq, isScalar } = await import("yaml");
