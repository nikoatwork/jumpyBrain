export { installExtension, checkExtension, listExtensions, setExtensionEnabled, removeExtension, prepareExtensions, isExtensionSafeMode, preparedFile, extensionState, leasePreparedExtension, confirmExtensionActivation } from "./registry.js";
export type { InstalledExtension } from "./registry.js";
export { ExtensionPackageError, assertId, jsonValue, text } from "./validation.js";
