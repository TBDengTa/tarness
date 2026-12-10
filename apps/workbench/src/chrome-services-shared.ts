import type { ServiceDefinition, ServiceDefinitionsInput } from "./service-definitions.js";
export const CHROME_SERVICE_CHANNELS = {
  list: "tarness:desktop:service-definitions-list",
  save: "tarness:desktop:service-definitions-save",
  remove: "tarness:desktop:service-definitions-remove",
} as const;
export type ServiceDefinitionResult = { ok: true; definitions: ServiceDefinition[] } | { ok: false; message: string };
export type { ServiceDefinition, ServiceDefinitionsInput };
