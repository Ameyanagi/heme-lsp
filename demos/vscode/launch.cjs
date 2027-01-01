const assert = require('node:assert/strict')
const path = require('node:path')
const vscode = require('vscode')

const { expectFixes } = require('./actions.cjs')
const targets = {
  'us-patent': ['US-Patent', 'dew.uspat', 'heme-patent-us', '9'],
  'jp-patent': ['JP-Patent', 'dew.jppat', 'heme-patent-jp', '９'],
  'us-law': ['US-Law', 'observatory.uslaw', 'uslaw', '101', 'station.uslaw'],
  'jp-law': ['JP-Law', 'chart.jplaw', 'jplaw', '第二条', 'lantern.jplaw'],
  blood: ['Blood', 'order.blood', 'heme-blood', 'subtotal', 'receipt.blood'],
  python: ['Python', 'greeter.py', 'python', 'greet', 'greeter.py']
}

async function eventually(label, check) {
  for (let i = 0; i < 150; i++) {
    const found = await check()
    if (found) return found
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const active = vscode.window.activeTextEditor
  assert.fail('Timed out waiting for ' + label + '. Active file ' + active?.document.fileName +
    ' at ' + JSON.stringify(active?.selection.active) + ', documents ' +
    vscode.workspace.textDocuments.map(doc => path.basename(doc.fileName)).join(', '))
}

exports.run = async function () {
  const app = process.env.HEME_DEMO_APP
  const [folder, file, mode, token, destination] = targets[app]
  const root = path.join(process.env.HEME_DEMO_FILES, folder)
  assert.equal(vscode.workspace.isTrusted, false)
  assert.deepEqual(vscode.workspace.workspaceFolders.map(item => item.uri.fsPath), [root])
  const installed = vscode.extensions.all.filter(item => /^heme-/.test(item.packageJSON.name))
  assert.deepEqual(installed.map(item => item.packageJSON.name).filter(name => name !== 'heme-demo-driver'), ['heme-' + app])
  const editor = await eventually(file, () => {
    const active = vscode.window.activeTextEditor
    if (active?.document.uri.fsPath === path.join(root, file) && active.selection.active.line > 0) return active
  })
  const { document: doc } = editor
  const start = editor.selection.active
  assert.equal(doc.languageId, mode)
  assert.equal(doc.getText(new vscode.Range(start, start.translate(0, token.length))), token)
  if (destination) {
    if (file !== destination) {
      // VS Code defers loading a second CLI tab until the user visits it.
      // Traverse the actual tabs to test the steps in the launcher hint.
      await vscode.commands.executeCommand('workbench.action.nextEditor')
      await eventually(destination, () => vscode.window.activeTextEditor?.document.uri.fsPath === path.join(root, destination))
      await vscode.commands.executeCommand('workbench.action.previousEditor')
      await eventually(file, () => vscode.window.activeTextEditor?.document.uri.fsPath === doc.uri.fsPath)
    }
    await eventually('definition in ' + destination, async () => {
      const locations = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, start) ?? []
      const uri = locations[0]?.uri ?? locations[0]?.targetUri
      return locations.length === 1 && uri?.fsPath === path.join(root, destination)
    })
  } else {
    const warning = await eventually('missing claim warning', () => vscode.languages.getDiagnostics(doc.uri)[0])
    assert.equal(warning.source, 'heme-' + app)
    assert.ok(warning.range.start.isEqual(start))
    const fixes = await expectFixes(doc, async () => {
      const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', doc.uri,
        new vscode.Range(start, start), 'quickfix')
      return actions.filter(action => action.edit?.has(doc.uri))
    })
    assert.equal(fixes.length, 3)
  }
  console.log('Heme launcher passed ' + app)
}
