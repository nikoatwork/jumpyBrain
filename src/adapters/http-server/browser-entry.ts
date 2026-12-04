// One browser bundle; pure controllers also remain directly importable in tests.
import "./lexical-editor.js";
export { prepareDropdown } from "./browser-dropdown.js";
export { setDisclosure } from "./browser-list.js";
export { splitEditableDocument, composeEditableDocument, withEditableTitle } from "./document-controller.js";
export { createMapController } from "./map-controller.js";
export { referenceEligibility } from "./reference-policy.js";
export { createReferenceCreation } from "./reference-creation.js";
export { memoryDocumentPath, createBrowserSearchRequest } from "./browser-transport.js";

export { createRecentWriteSearch } from "./recent-write-search.js";
export { installPageNavigation, sidebarPageGroup, sidebarPageAge } from "./browser-page-navigation.js";
export { installDocumentActions } from "./document-actions.js";
export { installExternalDocumentUpdates } from "./external-document-updates.js";
export { createFeedbackDiagnostics, installFeedback, diagnosticBuildInfo } from "./feedback.js";

export { installNoteAttention } from "./note-attention.js";

export { installSearchMaintenance } from "./search-maintenance.js";

export { installSystemMessages } from "./browser-system-messages.js";
export { installToast } from "./browser-toast.js";

export { selectGraphSearchResults } from "./graph-search.js";

export { installLivingSources } from "./living-sources.js";
export { installRelatedPages } from "./related-pages.js";
export { installPageBacklinks } from "./page-backlinks.js";
export { installGraphTopicPreview } from "./graph-topic-preview.js";

export { createBrowserCommands } from "./browser-commands.js";

export { searchPreview, readablePreview, appendSearchHighlight, resultEditContext, browserMemoryActor } from "./search-presentation.js";
export { installNoteFind } from "./note-find.js";
export { installAccessKeys } from "./access-keys.js";
export { installControlLabels } from "./browser-control-labels.js";

export { createPageNavigation } from "./workspace-navigation.js";

export { installNoteWorkspace } from "./note-workspace.js";

export { installFolderExplorer } from "./folder-explorer.js";

export { createLiveEditorSession } from "./live-editor-session.js";
export { createCollaborationEditor } from "./collaboration-editor.js";
export { createGenerationFeedback } from "./generation-feedback.js";

export { participantAppearance } from "./collaboration-appearance.js";
