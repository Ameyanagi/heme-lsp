const assert = require('node:assert/strict')
const vscode = require('vscode')
const { clientOptions } = require('./extension.cjs')

async function testLateActions() {
  const provide = clientOptions.middleware.provideCodeActions
  for (const outcome of ['current', 'changed', 'closed', 'cancelled']) {
    const document = { version: 4, isClosed: false }
    const token = { isCancellationRequested: false }
    let release
    const response = new Promise(resolve => { release = resolve })
    const request = provide(document, {}, {}, token, () => response)
    if (outcome === 'changed') document.version++
    if (outcome === 'closed') document.isClosed = true
    if (outcome === 'cancelled') token.isCancellationRequested = true
    release([{ title: 'Only current actions survive' }])
    assert.equal((await request).length, outcome === 'current' ? 1 : 0, outcome)
  }
}

async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail(message)
}

exports.run = async function () {
  await testLateActions()
  const extension = vscode.extensions.getExtension('heme-local.heme-notes')
  assert.ok(extension)
  const text = await vscode.workspace.openTextDocument({ content: 'TODO', language: 'plaintext' })
  await vscode.window.showTextDocument(text)
  assert.equal(extension.isActive, false, 'Notes must stay inactive on plaintext')
  const doc = await vscode.workspace.openTextDocument(process.env.HEME_TEST_NOTES)
  assert.equal(doc.languageId, 'heme-notes')
  const editor = await vscode.window.showTextDocument(doc)
  await waitFor(() => extension.isActive, 'Expected automatic activation on a .notes file')
  const diagnostics = () => vscode.languages.getDiagnostics(doc.uri)
  await waitFor(() => diagnostics().length === 1, 'Expected a TODO diagnostic')
  const warning = diagnostics()[0]
  assert.equal(warning.severity, vscode.DiagnosticSeverity.Warning)
  assert.equal(warning.code, 'unfinished-task')
  assert.equal(doc.getText(warning.range), 'TODO')
  const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, warning.range.start)
  assert.ok(hovers.some(hover => hover.contents.some(item => item.value.includes('unfinished') && item.value.includes('TODO'))))
  try {
    const original = doc.getText()
    const actions = await vscode.commands.executeCommand(
      'vscode.executeCodeActionProvider', doc.uri, warning.range, 'quickfix'
    )
    const task = actions.find(action => action.title === 'Mark task as done')
    assert.ok(task?.edit && task.kind?.value === 'quickfix', 'Expected a task Quick Fix')
    assert.ok(!task.isPreferred && !task.disabled)
    // The provider command exposes the edit but omits linked diagnostics.
    // The independent stdio test checks the diagnostic on the wire.
    const replacements = task.edit.get(doc.uri)
    assert.equal(task.edit.size, 1)
    assert.equal(replacements.length, 1)
    assert.ok(replacements[0].range.isEqual(warning.range))
    assert.equal(replacements[0].newText, 'DONE')
    assert.ok(await vscode.workspace.applyEdit(task.edit))
    assert.equal(doc.getText(), original.replace('TODO', 'DONE'))
    await waitFor(() => diagnostics().length === 0, 'Expected a clean document after the Quick Fix')
    await vscode.commands.executeCommand('undo')
    assert.equal(doc.getText(), original)
    await waitFor(() => diagnostics().some(d => d.range.isEqual(warning.range)), 'Undo did not restore the warning')

    // Programmatic editor edits can produce lone UTF-16 code units. Exercise
    // the real language client, including edits after the invalid unit.
    const start = warning.range.start
    // VS Code expands a deletion ending just after a high surrogate to
    // include the following code unit. Add a space so it cannot eat the T.
    const insertion = '\ud83d '
    const shifted = start.translate(0, insertion.length)
    assert.ok(await editor.edit(edit => edit.insert(start, insertion)))
    assert.equal(doc.getText(new vscode.Range(start, shifted)), insertion)
    await waitFor(() => diagnostics().some(d => d.range.start.isEqual(shifted)), 'Lost diagnostic after unpaired surrogate')
    const after = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, shifted)
    assert.ok(after.some(h => h.contents.some(item => item.value.includes('TODO'))))
    assert.ok(await editor.edit(edit => edit.delete(new vscode.Range(start, shifted))))
    assert.equal(doc.getText(warning.range), 'TODO')
    await waitFor(() => diagnostics().some(d => d.range.isEqual(warning.range)), 'Did not recover UTF-16 range')
    assert.ok(await editor.edit(edit => edit.delete(warning.range)))
    await waitFor(() => diagnostics().length === 0, 'Expected diagnostics to clear on edit')
  } finally {
    await vscode.commands.executeCommand('workbench.action.files.revert')
  }
  console.log('Heme Notes passed VS Code hover, UTF-16 diagnostics, Quick Fix, undo and edit tests')
}
