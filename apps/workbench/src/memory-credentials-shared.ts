export const MEMORY_CREDENTIAL_CHANNELS = {
  status: "tarness:memory-credential-status",
  set: "tarness:memory-credential-set",
  remove: "tarness:memory-credential-remove",
} as const;

export interface MemoryCredentialInput { targetId: string | null; url: string }
export type MemoryCredentialResult = { ok: true; configured: boolean; syncSupported: boolean } | { ok: false; message: string };
