const assert = require('node:assert/strict')
const path = require('node:path')
const vscode = require('vscode')

async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail(message)
}

exports.run = async function () {
  const doc = await vscode.workspace.openTextDocument(path.resolve(__dirname, '../../example/sample.notes'))
  assert.equal(doc.languageId, 'heme-notes')
  const editor = await vscode.window.showTextDocument(doc)
  await vscode.extensions.getExtension('heme-local.heme-notes').activate()
  const diagnostics = () => vscode.languages.getDiagnostics(doc.uri)
  await waitFor(() => diagnostics().length === 1, 'Expected a TODO diagnostic')
  const warning = diagnostics()[0]
  assert.equal(warning.severity, vscode.DiagnosticSeverity.Warning)
  assert.equal(doc.getText(warning.range), 'TODO')
  const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, warning.range.start)
  assert.ok(hovers.some(hover => hover.contents.some(item => item.value.includes('unfinished') && item.value.includes('TODO'))))
  try {
    assert.ok(await editor.edit(edit => edit.delete(warning.range)))
    await waitFor(() => diagnostics().length === 0, 'Expected diagnostics to clear on edit')
  } finally {
    await vscode.commands.executeCommand('workbench.action.files.revert')
  }
  console.log('Heme Notes passed VS Code hover, UTF-16 diagnostic and edit tests')
}
