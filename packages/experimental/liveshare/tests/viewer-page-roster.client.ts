/**
 * Test-only client roster of the assembled viewer page.
 *
 * A served viewer page is the owner's own Web shell with the owner's client plugins; this roster is the
 * subset the viewer page specs need: the wire plugin, the Gateway, remote access, the Session/Workspace controllers,
 * Session status, the menu service, presentation plugins, and the Liveshare `./client` face, which mounts the viewer
 * surfaces when the carrier names a share. Every row is the package's own `/client` face registered as a module-table
 * factory. It must be imported only after {@link prepareViewerRemoteFaces} answered the generated
 * `/remote` faces these plugins import.
 *
 * @module @tarness/dsh-experimental-liveshare/tests/viewer-page-roster
 */

import * as apiGateway from '@tarness/dsh-api-gateway/client'
import * as apiRemoteAccess from '@tarness/dsh-api-remote-access/client'
import * as apiRemotes from '@tarness/dsh-api-remotes/client'
import * as apiSessionController from '@tarness/dsh-api-session-controller/client'
import * as apiWorkspaceController from '@tarness/dsh-api-workspace-controller/client'
import * as clientConnection from '@tarness/dsh-client-connection/client'
import * as clientFileUpload from '@tarness/dsh-client-file-upload/client'
import * as clientLocale from '@tarness/dsh-client-locale/client'
import * as clientModules from '@tarness/dsh-client-modules/client'
import * as clientResources from '@tarness/dsh-client-resources/client'
import * as clientShortcuts from '@tarness/dsh-client-shortcuts/client'
import * as uiAttachment from '@tarness/dsh-client-ui-attachment/client'
import * as uiChat from '@tarness/dsh-client-ui-chat/client'
import * as uiContextMenu from '@tarness/dsh-client-ui-context-menu/client'
import * as uiConversation from '@tarness/dsh-client-ui-conversation/client'
import * as uiDeliverables from '@tarness/dsh-client-ui-deliverables/client'
import * as uiFileDrag from '@tarness/dsh-client-ui-file-drag/client'
import * as uiLayout from '@tarness/dsh-client-ui-layout/client'
import * as uiRenderer from '@tarness/dsh-client-ui-renderer/client'
import * as uiResponsive from '@tarness/dsh-client-ui-responsive/client'
import * as uiSession from '@tarness/dsh-client-ui-session/client'
import * as uiSessionStatus from '@tarness/dsh-client-ui-session-status/client'
import * as uiSettings from '@tarness/dsh-client-ui-settings/client'
import * as uiSidebar from '@tarness/dsh-client-ui-sidebar/client'
import * as uiSidebarRight from '@tarness/dsh-client-ui-sidebar-right/client'
import * as uiTheme from '@tarness/dsh-client-ui-theme/client'
import * as uiTool from '@tarness/dsh-client-ui-tool/client'
import * as uiTrajectory from '@tarness/dsh-client-ui-trajectory/client'
import * as uiWorkspace from '@tarness/dsh-client-ui-workspace/client'
import * as typertRegistry from '@tarness/dsh-typert-registry/client'
import * as liveshare from '../src/client/index.ts'

/** One module-table row: the entry id the Loader creates, and that plugin's client exports. */
export interface ViewerPageRosterRow {
  readonly id: string
  readonly exports: Readonly<Record<string, unknown>>
}

/** Entry id of the module-system bootstrap whose exports the facade hands to the module system. */
export const VIEWER_PAGE_BOOTSTRAP_ID = '@tarness/dsh-client-modules'

/** The viewer page roster; Cordis composes these entries by service injection, so order is irrelevant. */
export const VIEWER_PAGE_ROSTER: readonly ViewerPageRosterRow[] = [
  { id: '@tarness/dsh-typert-registry', exports: typertRegistry },
  { id: '@tarness/dsh-experimental-liveshare', exports: liveshare },
  { id: VIEWER_PAGE_BOOTSTRAP_ID, exports: clientModules },
  { id: '@tarness/dsh-client-connection', exports: clientConnection },
  { id: '@tarness/dsh-api-gateway', exports: apiGateway },
  { id: '@tarness/dsh-api-remote-access', exports: apiRemoteAccess },
  { id: '@tarness/dsh-api-remotes', exports: apiRemotes },
  { id: '@tarness/dsh-api-session-controller', exports: apiSessionController },
  { id: '@tarness/dsh-api-workspace-controller', exports: apiWorkspaceController },
  { id: '@tarness/dsh-client-file-upload', exports: clientFileUpload },
  { id: '@tarness/dsh-client-locale', exports: clientLocale },
  { id: '@tarness/dsh-client-resources', exports: clientResources },
  { id: '@tarness/dsh-client-shortcuts', exports: clientShortcuts },
  { id: '@tarness/dsh-client-ui-renderer', exports: uiRenderer },
  { id: '@tarness/dsh-client-ui-theme', exports: uiTheme },
  { id: '@tarness/dsh-client-ui-settings', exports: uiSettings },
  { id: '@tarness/dsh-client-ui-layout', exports: uiLayout },
  { id: '@tarness/dsh-client-ui-responsive', exports: uiResponsive },
  { id: '@tarness/dsh-client-ui-session', exports: uiSession },
  { id: '@tarness/dsh-client-ui-session-status', exports: uiSessionStatus },
  { id: '@tarness/dsh-client-ui-sidebar', exports: uiSidebar },
  { id: '@tarness/dsh-client-ui-conversation', exports: uiConversation },
  { id: '@tarness/dsh-client-ui-chat', exports: uiChat },
  { id: '@tarness/dsh-client-ui-context-menu', exports: uiContextMenu },
  { id: '@tarness/dsh-client-ui-tool', exports: uiTool },
  { id: '@tarness/dsh-client-ui-attachment', exports: uiAttachment },
  { id: '@tarness/dsh-client-ui-file-drag', exports: uiFileDrag },
  { id: '@tarness/dsh-client-ui-sidebar-right', exports: uiSidebarRight },
  { id: '@tarness/dsh-client-ui-trajectory', exports: uiTrajectory },
  { id: '@tarness/dsh-client-ui-deliverables', exports: uiDeliverables },
  { id: '@tarness/dsh-client-ui-workspace', exports: uiWorkspace },
]
