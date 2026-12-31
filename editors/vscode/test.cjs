const assert = require('node:assert/strict')
const vscode = require('vscode')
const { clientOptions } = require('./extension.cjs')
const { testCompletion } = require('./completion.cjs')

async function testLateActions() {
  const provide = clientOptions.middleware.provideCodeActions
  for (const outcome of ['current', 'changed', 'closed', 'cancelled', 'mode']) {
    const document = { uri: vscode.Uri.parse('untitled:test'), languageId: 'heme-notes', version: 4, isClosed: false }
    const token = { isCancellationRequested: false }
    let release
    const response = new Promise(resolve => { release = resolve })
    const request = provide(document, {}, {}, token, () => response)
    if (outcome === 'changed') document.version++
    if (outcome === 'closed') document.isClosed = true
    if (outcome === 'mode') document.languageId = 'plaintext'
    if (outcome === 'cancelled') token.isCancellationRequested = true
    release([{ title: 'Only current actions survive' }])
    assert.equal((await request).length, outcome === 'current' ? 1 : 0, outcome)
  }
}

// The workbench can cancel a provider command as other extensions finish
// registering. Only repeat a read-only lookup on the same document version.
// A nonempty response is checked immediately, even if its contents are wrong.
async function quickFixes(doc, range) {
  const { version, languageId } = doc
  return waitFor(async () => {
    assert.ok(!doc.isClosed && doc.version === version && doc.languageId === languageId)
    try {
      const items = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', doc.uri, range, 'quickfix')
      if (items?.length) return items
    } catch (error) {
      if (!(error instanceof vscode.CancellationError) && error.name !== 'Canceled') throw error
    }
  }, 'No Quick Fixes for ' + doc.uri + ' version ' + version)
}

async function testSelection() {
  const content = 'TODO keep\n測定 🔬 TODO\n猫 TODO\nTODO leave'
  const doc = await vscode.workspace.openTextDocument({ language: 'heme-notes', content })
  const editor = await vscode.window.showTextDocument(doc)
  const diagnostics = () => vscode.languages.getDiagnostics(doc.uri)
  await waitFor(() => diagnostics().length === 4, 'Expected four tasks before selection')
  editor.selection = new vscode.Selection(1, 0, 3, 0)
  const actions = await quickFixes(doc, editor.selection)
  const choice = actions.find(a => a.title === 'Mark 2 selected tasks as done')
  assert.ok(choice?.edit && !choice.isPreferred && !choice.disabled)
  assert.equal(choice.edit.get(doc.uri).length, 2)
  assert.ok(await vscode.workspace.applyEdit(choice.edit))
  assert.equal(doc.getText(), 'TODO keep\n測定 🔬 DONE\n猫 DONE\nTODO leave')
  await waitFor(() => diagnostics().length === 2, 'Expected both selected warnings to clear')
  assert.deepEqual(diagnostics().map(d => d.range.start.line).sort(), [0, 3])
  await vscode.commands.executeCommand('undo')
  assert.equal(doc.getText(), content)
  await waitFor(() => diagnostics().length === 4, 'One undo should restore both tasks')
}

async function testUnsaved(source) {
  const peer = await vscode.workspace.openTextDocument({ content: '日本語 🔬 TODO', language: 'heme-notes' })
  const editor = await vscode.window.showTextDocument(peer)
  const warnings = () => vscode.languages.getDiagnostics(peer.uri)
  await waitFor(() => warnings().length === 1, 'Unsaved notes should work before the first save')
  const { range } = warnings()[0]
  assert.equal(peer.getText(range), 'TODO')
  const fixes = await quickFixes(peer, range)
  const fix = fixes.find(item => item.title === 'Mark task as done')
  assert.equal(fix.edit.get(peer.uri)[0].newText, 'DONE')
  // Simulate a delayed cross-file answer with real VS Code document objects.
  // Rechecking the original document alone would let the stale peer edit in.
  const provide = clientOptions.middleware.provideCodeActions
  const ask = async change => {
    const patch = new vscode.WorkspaceEdit()
    patch.insert(peer.uri, new vscode.Position(0, 0), 'prefix')
    const actions = [{ title: 'other tab', edit: patch }, { title: 'this tab' }]
    return provide(source, {}, {}, { isCancellationRequested: false }, async () => {
      await change()
      return actions
    })
  }
  assert.equal((await ask(async () => {})).length, 2)
  const edited = await ask(() => editor.edit(builder => builder.insert(new vscode.Position(0, 0), 'x')))
  assert.deepEqual(edited.map(a => a.title), ['this tab'])
  const switched = await ask(() => vscode.languages.setTextDocumentLanguage(peer, 'plaintext'))
  assert.deepEqual(switched.map(a => a.title), ['this tab'])
  await waitFor(() => !warnings().length, 'Changing language must clear the previous warning')
}

async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail(typeof message === 'function' ? message() : message)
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
    const actions = await quickFixes(doc, warning.range)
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
  await testUnsaved(doc)
  await testSelection()
  await testCompletion(waitFor)
  console.log('Heme Notes passed VS Code hover, UTF-16 diagnostics, Quick Fix, selection, undo, unsaved buffers and late peer edits')
}
