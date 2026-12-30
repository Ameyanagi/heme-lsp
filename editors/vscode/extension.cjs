const path = require('node:path')
const { LanguageClient, TransportKind } = require('vscode-languageclient/node')

let client

// Notes returns single-document fixes. Discard a late response if a new
// version arrived while the language client converted the workspace edit.
async function provideCodeActions(document, range, context, token, next) {
  const version = document.version
  const actions = await next(document, range, context, token)
  return document.isClosed || token.isCancellationRequested || document.version !== version ? [] : actions
}

const clientOptions = {
  documentSelector: [{ language: 'heme-notes', scheme: 'file' }],
  middleware: { provideCodeActions }
}

exports.clientOptions = clientOptions
exports.activate = async function () {
  const command = path.resolve(__dirname, '../../notes-lsp')
  client = new LanguageClient(
    'heme-notes', 'Heme Notes',
    { command, transport: TransportKind.stdio, options: { cwd: path.dirname(command) } },
    clientOptions
  )
  await client.start()
}

exports.deactivate = () => client?.stop()
