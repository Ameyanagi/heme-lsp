const path = require('node:path')
const { LanguageClient, TransportKind } = require('vscode-languageclient/node')

let client

exports.activate = async function () {
  const command = path.resolve(__dirname, '../../notes-lsp')
  client = new LanguageClient(
    'heme-notes', 'Heme Notes',
    { command, transport: TransportKind.stdio, options: { cwd: path.dirname(command) } },
    { documentSelector: [{ language: 'heme-notes', scheme: 'file' }] }
  )
  await client.start()
}

exports.deactivate = () => client?.stop()
