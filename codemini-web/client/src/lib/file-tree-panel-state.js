// Mode handling for FileTreePanel (right sidebar "files" tab).
//
// The panel has two modes: "tree" (browse) and "preview" (one file open).
// Clicking a file sets mode to "preview" immediately and fetches the content;
// the tree must only be (re)loaded while in "tree" mode. Reloading on the
// transient "preview, nothing fetched yet" state resets the panel back to
// "tree" and the preview never shows.

export function shouldLoadTreeForMode(mode) {
  return mode !== 'preview';
}

// Only restore a persisted "preview" when there is content to show; a
// persisted mid-load state (mode "preview", preview null) would render a blank pane.
export function restoredFileTreeMode(persistedState) {
  return persistedState?.mode === 'preview' && persistedState?.preview ? 'preview' : 'tree';
}
