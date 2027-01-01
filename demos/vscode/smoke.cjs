const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const vscode = require('vscode')

const { expectFixes } = require('./actions.cjs')
const root = process.env.HEME_DEMO_FILES
const fromCommands = process.env.HEME_DEMO_START === 'commands'
const modes = {
  'heme-patent-us': 'heme-us-patent',
  'heme-patent-jp': 'heme-jp-patent',
  uslaw: 'heme-us-law',
  jplaw: 'heme-jp-law',
  'heme-blood': 'heme-blood',
  python: 'heme-python'
}
const extension = mode => vscode.extensions.getExtension(
  (mode === 'python' ? 'heme-local.' : 'ameyanagi.') + modes[mode]
)
const warnings = doc => vscode.languages.getDiagnostics(doc.uri)
const run = (name, ...args) => vscode.commands.executeCommand('vscode.execute' + name + 'Provider', ...args)

function text(doc, needle) {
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
    // Commands demonstrating cross-file jumps open both files.
    doc = find()
    if (!doc) {
      await vscode.commands.executeCommand(modes[mode] + '.openExample')
      doc = await eventually('unsaved example ' + file, find)
    }
    assert.equal(doc.uri.scheme, 'untitled')
  } else {
    doc = await vscode.workspace.openTextDocument(sample)
  }
  await vscode.window.showTextDocument(doc, { preview: false })
  assert.equal(doc.languageId, mode)
  await eventually(file + ' symbols', async () => (await run('DocumentSymbol', doc.uri))?.length)
  assert.ok(extension(mode)?.isActive, 'Expected automatic activation of ' + mode)
  return doc
}

function definitionTarget(location) {
  return {
    uri: location.uri ?? location.targetUri,
    range: location.range ?? location.targetSelectionRange ?? location.targetRange
  }
}

async function jump(doc, needle, target, selection) {
  const found = await eventually(needle, async () => {
    const locations = await run('Definition', doc.uri, text(doc, needle))
    if (locations?.length) return locations
  })
  assert.equal(found.length, 1, needle)
  const hit = definitionTarget(found[0])
  assert.equal(hit.uri.toString(), target.uri.toString(), needle)
  assert.equal(target.getText(hit.range), selection)
}

async function marker(doc) {
  const source = modes[doc.languageId]
  const expected = doc.languageId === 'heme-patent-jp' ? '９' : '9'
  const warning = await eventually(source + ' warning', () => warnings(doc).find(d => d.source === source))
  assert.equal(warnings(doc).length, 1)
  assert.equal(doc.getText(warning.range), expected)
  return warning.range
}

async function repair(doc, other) {
  const jp = doc.languageId === 'heme-patent-jp'
  const digits = jp ? ['１', '２', '３'] : ['1', '2', '3']
  const second = jp ? '請求項２' : 'Claim 2'
  const editor = await vscode.window.showTextDocument(doc)
  const before = doc.getText()
  const dirty = doc.isDirty
  const otherVersion = other.version
  const range = await marker(doc)
  const { start, end } = range
  assert.equal(start.line, jp ? 18 : 16)
  if (!jp) assert.equal(start.character, 61, 'Update --goto in start.sh for this example')
  assert.equal((await run('Hover', doc.uri, start)).length, 0, 'No repeated warning on hover')
  const fixes = async () => (await run('CodeAction', doc.uri, new vscode.Range(start, start), 'quickfix'))
    .filter(action => /^(Change reference to Claim |引用を請求項)/.test(action.title))
  const choices = await expectFixes(doc, fixes)
  assert.equal(choices.length, 3)
  for (const [index, action] of choices.entries()) {
    assert.equal(action.kind?.value, 'quickfix')
    assert.ok(!action.isPreferred && !action.disabled && !action.command)
    assert.equal(action.edit.size, 1)
    const edits = action.edit.get(doc.uri)
    assert.equal(edits.length, 1)
    assert.ok(edits[0].range.isEqual(range))
    assert.equal(edits[0].newText, digits[index])
  }
  assert.ok(choices[1].title.includes(second))
  const fixed = before.slice(0, doc.offsetAt(start)) + digits[1] + before.slice(doc.offsetAt(end))
  assert.ok(await vscode.workspace.applyEdit(choices[1].edit))
  assert.equal(doc.getText(), fixed)
  await eventually('repaired draft', () => !warnings(doc).length)
  assert.deepEqual(await fixes(), [])
  const [definition, ...extra] = await run('Definition', doc.uri, start)
  assert.equal(extra.length, 0)
  const hit = definitionTarget(definition)
  assert.equal(hit.uri.toString(), doc.uri.toString())
  assert.equal(hit.range.start.line, 7)
  assert.equal(doc.getText(hit.range), digits[1])
  const refs = await run('Reference', doc.uri, start)
  assert.ok(refs.every(loc => loc.uri.toString() === doc.uri.toString()))
  assert.deepEqual(refs.map(loc => loc.range.start.line).sort((a, b) => a - b), jp ? [7, 15, 18] : [7, 13, 16])
  await vscode.commands.executeCommand('undo')
  assert.equal(doc.getText(), before)
  assert.equal(doc.isDirty, dirty)
  assert.ok((await marker(doc)).isEqual(range))

  // Authors also get completions while typing a reference from scratch.
  assert.ok(await editor.edit(edit => edit.delete(range)))
  await eventually('blank number', () => !warnings(doc).length)
  const offered = await run('CompletionItem', doc.uri, start)
  const item = offered.items.find(candidate => candidate.label === second)
  assert.ok(item, second)
  const replacement = item.range.replacing ?? item.range
  assert.ok(replacement.isEmpty && replacement.start.isEqual(start))
  assert.equal(item.insertText, digits[1])
  assert.ok(await editor.edit(edit => edit.replace(replacement, item.insertText)))
  assert.equal(doc.getText(), fixed)
  await vscode.commands.executeCommand('undo')
  await vscode.commands.executeCommand('undo')
  assert.equal(doc.getText(), before)
  await marker(doc)
  assert.equal(other.version, otherVersion)
  await marker(other)
}

async function switchMode(us, jp) {
  let doc = await vscode.workspace.openTextDocument({ language: us.languageId, content: us.getText() })
  await vscode.window.showTextDocument(doc)
  await marker(doc)
  doc = await vscode.languages.setTextDocumentLanguage(doc, 'plaintext')
  await eventually('old diagnostics cleared', () => !warnings(doc).length)
  const editor = await vscode.window.showTextDocument(doc)
  assert.ok(await editor.edit(edit => edit.replace(new vscode.Range(doc.positionAt(0),
    doc.positionAt(doc.getText().length)), jp.getText())))
  doc = await vscode.languages.setTextDocumentLanguage(doc, jp.languageId)
  await marker(doc)
  await marker(us)
  await marker(jp)
}

exports.run = async function () {
  assert.equal(vscode.workspace.isTrusted, false)
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath, root)
  for (const old of ['heme-local.heme-law', 'heme-local.heme-patent']) {
    assert.equal(vscode.extensions.getExtension(old), undefined)
  }
  const plain = await vscode.workspace.openTextDocument({ language: 'plaintext', content: '1. A draft of claim 9.' })
  await vscode.window.showTextDocument(plain)
  for (const mode of Object.keys(modes)) {
    assert.equal(extension(mode)?.isActive, false, 'Unexpected activation of ' + mode)
  }

  // Check both activation orders in fresh profiles, before all six run together.
  const usFirst = !fromCommands
  const countries = usFirst ? ['US', 'JP'] : ['JP', 'US']
  const patents = {}
  const laws = {}
  for (const country of countries) {
    const id = country.toLowerCase()
    patents[id] = await open(country + '-Patent/dew.' + id + 'pat', 'heme-patent-' + id)
    await marker(patents[id])
    if (country === countries[0]) {
      assert.equal(extension('heme-patent-' + countries[1].toLowerCase()).isActive, false)
    }
    const files = id === 'us' ? ['station', 'observatory'] : ['lantern', 'chart']
    for (const file of files) laws[file] = await open(country + '-Law/' + file + '.' + id + 'law', id + 'law')
    if (country === countries[0]) assert.equal(extension(countries[1].toLowerCase() + 'law').isActive, false)
  }
  const { us, jp } = patents
  const { station, observatory, lantern, chart } = laws
  const receipt = await open('Blood/receipt.blood', 'heme-blood')
  const order = await open('Blood/order.blood', 'heme-blood')
  const python = await open('Python/greeter.py', 'python')
  await jump(observatory, '101.\n', station, '§ 101')
  await jump(chart, '第二条', lantern, '第二条')
  await jump(order, 'subtotal(item)', receipt, 'subtotal')
  await jump(python, 'greet("Ada")', python, 'greet')
  await jump(jp, '１に記載', jp, '１')
  await repair(us, jp)
  await repair(jp, us)
  await switchMode(us, jp)
  for (const doc of [jp, lantern]) {
    const settings = vscode.workspace.getConfiguration('editor', doc)
    assert.equal(settings.get('unicodeHighlight.nonBasicASCII'), false)
    assert.equal(settings.get('unicodeHighlight.invisibleCharacters'), true)
    assert.equal(settings.get('unicodeHighlight.allowedCharacters')['\u3000'], true)
  }
  assert.notEqual(vscode.workspace.getConfiguration('editor', python).get('unicodeHighlight.nonBasicASCII'), false)
  for (const doc of [plain, station, observatory, lantern, chart, receipt, order, python]) {
    assert.deepEqual(warnings(doc), [], doc.fileName)
  }
  assert.equal(vscode.workspace.isTrusted, false)
  console.log('Heme demo passed six installed servers, independent activation, both Quick Fixes, undo, completions, jumps and mode switching with ' +
    (fromCommands ? 'unsaved examples' : 'local files'))
}
