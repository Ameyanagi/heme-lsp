const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const vscode = require('vscode')

const root = process.env.HEME_DEMO_FILES
const fromCommands = process.env.HEME_DEMO_START === 'commands'
const samples = {
  'heme-patent-us': 'heme-patent.openUSExample',
  'heme-patent-jp': 'heme-patent.openJPExample',
  uslaw: 'heme-law.openUSExample',
  jplaw: 'heme-law.openJPExample',
  'heme-blood': 'heme-blood.openExample'
}
const text = (doc, needle) => {
  const at = doc.getText().indexOf(needle)
  assert.ok(at >= 0, needle)
  return doc.positionAt(at)
}

async function eventually(label, read) {
  for (let i = 0; i < 120; i++) {
    const value = await read()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail('Timed out waiting for ' + label)
}

async function open(file, mode) {
  const sample = path.join(root, file)
  let doc
  if (fromCommands) {
    const content = await fs.readFile(sample, 'utf8')
    const find = () => vscode.workspace.textDocuments.find(
      item => item.isUntitled && item.languageId === mode && item.getText() === content
    )
    // A cross-file command opens both partners. Reuse the second one.
    doc = find()
    if (!doc) {
      if (samples[mode]) await vscode.commands.executeCommand(samples[mode])
      else await vscode.workspace.openTextDocument({ language: mode, content })
      doc = await eventually('unsaved example ' + file, find)
    }
    assert.equal(doc.uri.scheme, 'untitled')
  } else {
    doc = await vscode.workspace.openTextDocument(sample)
  }
  await vscode.window.showTextDocument(doc, { preview: false })
  assert.equal(doc.languageId, mode)
  await eventually(file + ' symbols', async () => {
    const result = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri)
    return result?.length
  })
  return doc
}

async function jump(doc, needle, target, selection) {
  const found = await eventually(needle, async () => {
    const locations = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, text(doc, needle))
    if (locations?.length) return locations
  })
  assert.equal(found.length, 1, needle)
  assert.equal(found[0].uri.toString(), target.uri.toString(), needle)
  assert.equal(target.getText(found[0].range), selection)
}

const warnings = doc => vscode.languages.getDiagnostics(doc.uri)

exports.run = async function () {
  assert.equal(vscode.workspace.isTrusted, false)
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath, root)
  const us = await open('Patents/dew.uspat', 'heme-patent-us')
  const jp = await open('Patents/dew.jppat', 'heme-patent-jp')
  const station = await open('Law/station.uslaw', 'uslaw')
  const observatory = await open('Law/observatory.uslaw', 'uslaw')
  const lantern = await open('Law/lantern.jplaw', 'jplaw')
  const chart = await open('Law/chart.jplaw', 'jplaw')
  const receipt = await open('Blood/receipt.blood', 'heme-blood')
  const order = await open('Blood/order.blood', 'heme-blood')
  const python = await open('Python/greeter.py', 'python')
  for (const id of ['heme-local.heme-law', 'heme-local.heme-patent', 'heme-local.heme-python', 'ameyanagi.heme-blood']) {
    const ext = vscode.extensions.getExtension(id)
    assert.ok(ext?.isActive, 'Expected automatic activation of ' + id)
  }
  await jump(observatory, '101.\n', station, '\u00a7 101')
  await jump(chart, '第二条', lantern, '第二条')
  await jump(order, 'subtotal(item)', receipt, 'subtotal')
  await jump(python, 'greet("Ada")', python, 'greet')
  await jump(jp, '１に記載', jp, '１')
  for (const doc of [us, jp]) {
    assert.equal(warnings(doc).length, 1)
    assert.equal(warnings(doc)[0].source, 'heme-patent')
  }
  const marker = warnings(us)[0].range
  assert.equal(us.getText(marker), '9')
  for (const doc of [us, jp]) {
    const warning = warnings(doc)[0]
    const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, warning.range.start)
    for (const result of hovers.flatMap(h => h.contents)) {
      const message = (result.value ?? result).replaceAll('&nbsp;', ' ')
      assert.ok(!message.includes(warning.message), 'Hover duplicates the diagnostic')
    }
  }
  const editor = await vscode.window.showTextDocument(us)
  assert.ok(await editor.edit(edit => edit.delete(marker)))
  const offered = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', us.uri, marker.start)
  const item = offered.items.find(item => item.label === 'Claim 2')
  assert.ok(item, 'Expected claim 2 in this file')
  const range = item.range.replacing ?? item.range
  assert.ok(range.isEmpty && range.start.isEqual(marker.start))
  assert.ok(await editor.edit(edit => edit.replace(range, item.insertText)))
  await eventually('repaired draft', () => !warnings(us).length)
  assert.ok(us.lineAt(16).text.endsWith('claim 2.'))
  const defs = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', us.uri, marker.start)
  assert.equal(defs.length, 1)
  assert.equal(defs[0].range.start.line, 7)
  assert.equal(us.getText(defs[0].range), '2')
  const refs = await vscode.commands.executeCommand('vscode.executeReferenceProvider', us.uri, marker.start)
  assert.deepEqual(refs.map(loc => loc.range.start.line).sort((a, b) => a - b), [7, 13, 16])
  assert.equal(jp.getText(warnings(jp)[0].range), '９')
  for (const doc of [jp, lantern]) {
    const settings = vscode.workspace.getConfiguration('editor', doc)
    assert.equal(settings.get('unicodeHighlight.nonBasicASCII'), false)
    assert.equal(settings.get('unicodeHighlight.invisibleCharacters'), true)
    assert.equal(settings.get('unicodeHighlight.allowedCharacters')['\u3000'], true)
  }
  assert.notEqual(vscode.workspace.getConfiguration('editor', python).get('unicodeHighlight.nonBasicASCII'), false)
  for (const doc of [station, observatory, lantern, chart, receipt, order, python]) {
    assert.deepEqual(warnings(doc), [], doc.fileName)
  }
  assert.equal(vscode.workspace.isTrusted, false)
  console.log('Heme demo passed four installed servers and six language modes with ' + (fromCommands ? 'unsaved examples' : 'local files'))
}
