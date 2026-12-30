// Drive the suggest widget against the completion fixture. See test.cjs.
const assert = require('node:assert/strict')
const vscode = require('vscode')
const { LanguageClient, TransportKind } = require('vscode-languageclient/node')

exports.testCompletion = async function (waitFor) {
  const lists = []
  const resolved = []
  // Observe the replies before the client applies the list defaults.
  const sendRequest = async (type, param, token, next) => {
    const result = await next(type, param, token)
    const method = type.method ?? type
    if (method === 'textDocument/completion') lists.push(structuredClone(result))
    if (method === 'completionItem/resolve') resolved.push(structuredClone({ param, result }))
    return result
  }
  const client = new LanguageClient(
    'completion-fixture', 'Completion fixture',
    { command: process.env.HEME_COMPLETION_SERVER, transport: TransportKind.stdio },
    { documentSelector: [{ language: 'plaintext', scheme: 'untitled' }], middleware: { sendRequest } }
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
    resolved.length = 0
    const focused = label => waitFor(() => resolved.find(({ param }) => param.label === label), 'Not resolved: ' + label)
    await vscode.commands.executeCommand('editor.action.triggerSuggest')
    await focused('mean')
    await vscode.commands.executeCommand('selectNextSuggestion')
    const { param, result } = await focused('measure')
    assert.deepEqual(Object.keys(param.data).sort(), ['check', 'fields', 'revision', 'value', 'version'])
    assert.deepEqual(result.documentation, { kind: 'markdown', value: 'Insert the **measure** template 📘' })
    await vscode.commands.executeCommand('acceptSelectedSuggestion')
    await waitFor(() => doc.getText() === '#measure\nPlan\n朝 🔬 測定 🔬: value ± error 終', 'Wrong text after accepting')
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
