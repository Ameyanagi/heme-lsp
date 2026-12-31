// Drive the suggest widget against the completion fixture. See test.cjs.
const assert = require('node:assert/strict')
const vscode = require('vscode')
const { LanguageClient, TransportKind } = require('vscode-languageclient/node')

exports.testCompletion = async function (waitFor) {
  const lists = []
  const resolved = new Map()
  let focus
  // Observe the replies before the client applies the list defaults.
  const sendRequest = async (type, param, token, next) => {
    const method = type.method ?? type
    if (method === 'textDocument/completion') focus = undefined
    const result = await next(type, param, token)
    if (method === 'textDocument/completion') lists.push(structuredClone(result))
    if (method === 'completionItem/resolve') resolved.set(token, structuredClone({ param, result }))
    return result
  }
  // A wire response can arrive before the language client has converted its
  // additional edits. Accepting the snippet then can lose the edit on line 0.
  const resolveCompletionItem = async (item, token, next) => {
    const entry = { token }
    focus = entry
    entry.item = await next(item, token)
    return entry.item
  }
  const client = new LanguageClient(
    'completion-fixture', 'Completion fixture',
    { command: process.env.HEME_COMPLETION_SERVER, transport: TransportKind.stdio },
    { documentSelector: [{ language: 'plaintext', scheme: 'untitled' }], middleware: { sendRequest, resolveCompletionItem } }
  )
  // VS Code cannot resolve a command, so the list must have it.
  const commands = []
  const counter = vscode.commands.registerCommand('fixture.count', () => { commands.push('count') })
  await client.start()
  try {
    const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: 'Plan\n朝 🔬  終' })
    const editor = await vscode.window.showTextDocument(doc)
    const start = new vscode.Position(1, '朝 🔬 '.length)
    const typed = new vscode.Range(start, start.translate(0, 2))
    assert.ok(await editor.edit(edit => edit.insert(start, 'me')))
    editor.selection = new vscode.Selection(typed.end, typed.end)

    // The provider command returns what VS Code itself received and resolved.
    const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, typed.end, undefined, 4)
    const items = list.items.filter(item => item.kind === vscode.CompletionItemKind.Snippet)
    assert.deepEqual(items.map(item => item.label), ['mean', 'measure', 'memo', 'method'])
    for (const item of items) {
      assert.ok(item.range.isEqual(typed))
      assert.equal(item.documentation.value, `Insert the **${item.label}** template 📘`)
    }
    const wire = lists.at(-1)
    const { data, ...shared } = wire.itemDefaults
    assert.deepEqual(shared, { editRange: { start: { line: 1, character: 5 }, end: { line: 1, character: 7 } }, insertTextFormat: 2 })
    assert.deepEqual(Object.keys(data).sort(), ['fields', 'revision', 'version'])
    assert.deepEqual(wire.applyKind, { data: 2 })
    for (const item of wire.items) {
      assert.ok(!item.textEdit && item.textEditText && !item.documentation && !item.additionalTextEdits)
      assert.equal(item.command.command, 'fixture.count')
      assert.deepEqual(Object.keys(item.data).sort(), ['check', 'value'])
    }

    // Focusing an entry in the widget resolves it.
    resolved.clear()
    focus = undefined
    await vscode.commands.executeCommand('editor.action.triggerSuggest')
    // A provider registering during startup can refresh the list and cancel
    // resolution mid-selection. Move once per fresh first entry. Never accept
    // a response for an item that has since lost focus.
    let moved
    const { param, result } = await waitFor(async () => {
      if (!focus?.item || focus.token.isCancellationRequested) return
      const { item, token } = focus
      const label = item.label
      assert.equal(item.additionalTextEdits?.length, 1)
      assert.equal(item.additionalTextEdits[0].newText, `#${label}\n`)
      const reply = resolved.get(token)
      assert.ok(reply, 'Missing resolve response for ' + label)
      assert.equal(reply.param.label, label)
      if (label === 'mean') {
        if (moved !== focus) {
          moved = focus
          await vscode.commands.executeCommand('selectNextSuggestion')
        }
        return
      }
      assert.ok(moved, 'Expected mean to be focused first')
      assert.equal(label, 'measure')
      return reply
    }, () => 'Expected a resolved measure suggestion, last focus was ' + focus?.item?.label)
    assert.deepEqual(Object.keys(param.data).sort(), ['check', 'fields', 'revision', 'value', 'version'])
    assert.deepEqual(result.documentation, { kind: 'markdown', value: 'Insert the **measure** template 📘' })
    await vscode.commands.executeCommand('acceptSelectedSuggestion')
    await waitFor(() => doc.getText() === '#measure\nPlan\n朝 🔬 測定 🔬: value ± error 終',
      () => 'Wrong text after accepting measure: ' + JSON.stringify(doc.getText()))
    await waitFor(() => commands.length === 1, 'The command of the accepted item did not run')
    await waitFor(() => doc.getText(editor.selection) === 'value', 'The first placeholder is not selected')
    await vscode.commands.executeCommand('type', { text: '12' })
    await vscode.commands.executeCommand('jumpToNextSnippetPlaceholder')
    await vscode.commands.executeCommand('type', { text: '3' })
    assert.equal(doc.getText(), '#measure\nPlan\n朝 🔬 測定 🔬: 12 ± 3 終')
    assert.ok(doc.isUntitled && doc.isDirty)
    console.log('VS Code completion passed itemDefaults', Object.keys(wire.itemDefaults).sort().join(', '), 'applyKind', wire.applyKind)
  } finally {
    counter.dispose()
    await client.stop()
  }
}
