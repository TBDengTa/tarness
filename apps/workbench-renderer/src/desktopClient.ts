import { StudioClientImpl } from "@tarness/client";
import { createDesktopTransport } from "@tarness/transport-desktop";
import { initializeConversationClient } from "./conversationWorkspace/client";
import { PREVIEW_MODE_SWITCH_ENABLED, readStoredPreviewMode } from "./preview/mode";

// Share the first IPC request with App while the rest of the renderer loads.
const bridge = globalThis.ompStudio;
export const desktopClient = bridge && !globalThis.OMP_STUDIO_CLIENT && !globalThis.OMP_STUDIO_WEB_ENTRY
  && document.getElementById("root") && !new URL(window.location.href).searchParams.has("dockHost")
  ? new StudioClientImpl(createDesktopTransport(bridge)) : undefined;
if (desktopClient && !(PREVIEW_MODE_SWITCH_ENABLED && readStoredPreviewMode())) {
  // A failed prefetch is evicted by initializeConversationClient; App handles retries.
  void initializeConversationClient(desktopClient).catch(() => undefined);
}
