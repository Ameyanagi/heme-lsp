const vscode = require('vscode')

// VS Code cancels an in-flight result if a different provider registers
// during startup. The command then returns [] or throws CancellationError.
// Allow brief retries of a positive lookup on the same snapshot. Never retry
// partial, stale or negative probes, and never replay an edit.
// https://github.com/microsoft/vscode/blob/main/src/vs/editor/contrib/codeAction/browser/codeAction.ts#L143-L148
exports.expectFixes = async (doc, read) => {
  const { version, languageId } = doc
  const current = () => !doc.isClosed && doc.version === version && doc.languageId === languageId
  for (const delay of [0, 40, 80, 160, 320]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    if (!current()) throw Error('The selected draft changed while waiting for Quick Fixes')
    try {
      const actions = await read()
      if (!current()) throw Error('The selected draft changed before the Quick Fix reply')
      if (actions.length > 0) return actions
    } catch (error) {
      if (!(error instanceof vscode.CancellationError) && error?.name !== 'Canceled') throw error
    }
  }
  return []
}
