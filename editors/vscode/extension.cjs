const path = require('node:path')
const vscode = require('vscode')
const { LanguageClient, TransportKind } = require('vscode-languageclient/node')

let client

const documentSelector = [
  { language: 'heme-notes', scheme: 'file' },
  { language: 'heme-notes', scheme: 'untitled' }
]

// vscode-languageclient converts versioned changes to plain WorkspaceEdits.
// Record document identities before asking, while the version is still known.
async function provideCodeActions(document, range, context, token, next) {
  const { version, languageId } = document
  const peers = new Map()
  for (const doc of vscode.workspace.textDocuments) {
    if (doc !== document && vscode.languages.match(documentSelector, doc)) {
      peers.set(doc.uri.toString(), { doc, version: doc.version, languageId: doc.languageId })
    }
  }
  // Changing language twice can leave the original mode and version intact.
  let closed = false
  const watch = vscode.workspace.onDidCloseTextDocument(doc => {
    if (doc === document) closed = true
    peers.delete(doc.uri.toString())
  })
  try {
    const actions = await next(document, range, context, token)
    if (closed || document.isClosed || token.isCancellationRequested ||
        document.version !== version || document.languageId !== languageId) return []
    return actions?.filter(action => !action.edit || action.edit.entries().every(([uri]) => {
      const key = uri.toString()
      if (key === document.uri.toString()) return true
      const peer = peers.get(key)
      return peer && !peer.doc.isClosed && peer.doc.version === peer.version && peer.doc.languageId === peer.languageId
    }))
  } finally {
    watch.dispose()
  }
}

const clientOptions = {
  documentSelector,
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
