# Serving a byte stream

Use `heme_concurrent.serve_transport` when the host supplies a connected byte stream. The same runner handles framing, cancellation, queue limits, editor replies and shutdown for stdio and custom streams. For an application that already handles complete JSON bodies, `server.handle(body)?` returns the outgoing bodies in order. Check `server.exit_code()` after each call.

| Session | Standard I/O | Supplied `Transport` |
| --- | --- | --- |
| One callback at a time | `serve_stdio` | `serve_transport` |
| [Parallel reads](parallel.md) already registered | `serve_registered` | `serve_transport_registered` |
| Register parallel reads and serve | `serve_parallel` | `serve_transport_parallel` |
| [Share a provider index](indexed-reads.md) | `serve_snapshot` | `serve_transport_snapshot` |

To [post events from your own threads](background-work.md#serve-with-your-own-execution), create the execution yourself and use `serve_execution`, `serve_execution_registered` or `serve_execution_snapshot` with a `Transport`.

The standard I/O entry points supply `Transport.Stdio()`. Each pair accepts the same arguments and returns the same exit code or error. A host supplying its own transport provides `std.tasks.Tasks` and `heme_concurrent.Transport`. Each connection needs its own server.

## Frame replies in a host loop

When a host owns the read and write loop, feed incoming bytes to `heme.Decoder` and drain `decoder.next()?` after each read. At EOF, `decoder.finish()?` checks for a truncated frame. Pass each complete body to `server.handle(body)?`.

Create one `let writer = heme.FrameWriter.new()` per connection. Pass each returned batch to `writer.write(replies) { chunk => write_all(chunk)? }?`. The callback must consume the whole borrowed slice before returning. One chunk can contain several small frames, or just the body of a large reply. An empty batch makes no calls. Heme flushes the last bytes before `write` returns and keeps only a bounded scratch buffer for reuse.

On a sink error, stop using that stream. Some bytes may already have reached the peer. The [host example](../tests/consumer/frame_writer_tests.blood) shows how the callback propagates the host's own error type. For a single owned frame use `heme.frame(payload)`. To append to a buffer you already own use `heme.frame_into(payload, mut bytes)`.

## Connect an in-process editor

This test queues a short conversation before starting the server. A peer task reads replies while the server runs. After `exit`, closing the server's write end lets the peer drain the last reply and finish. The editor can keep its write end open the entire time.

```blood
namespace threaded

@derive(Copy)
priv struct Session {}

priv fn read_replies(editor: heme_concurrent.Duplex) -> u64
    fails { std.sys.IoError, heme.FrameError } {
    let decoder = heme.Decoder.new()
    let count = 0u64
    loop {
        if editor.wait_read(.Some(5000000000)) is .Timeout {
            fail std.sys.io(.TimedOut, "waiting for the server")
        }
        let bytes = std.bytes.Bytes.new()
        if editor.read(mut bytes)? == 0 {
            decoder.finish()?
            return count
        }
        decoder.push(bytes)
        while decoder.next()?.is_some() { count += 1 }
    }
}

@tag("native")
@timeout(ms: 10000)
test "a session sends both replies before EOF" {
    provide { std.tasks.PoolTasks } {
        let (stream, editor) = heme_concurrent.Duplex.pair(4096)
        defer heme_concurrent.Duplex.close(move stream)
        defer heme_concurrent.Duplex.close(move editor)
        editor.write_all(heme.frame(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{}}}"#))?
        editor.write_all(heme.frame(r#"{"jsonrpc":"2.0","method":"initialized","params":{}}"#))?
        editor.write_all(heme.frame(r#"{"jsonrpc":"2.0","id":2,"method":"shutdown"}"#))?
        editor.write_all(heme.frame(r#"{"jsonrpc":"2.0","method":"exit"}"#))?

        let server = heme.Server.new(move Session {}, move heme.Handlers<Session> {})
        let (code, replies) = scope {
            let peer = fork { read_replies(editor) ?? 0u64 }
            let code = provide { heme_concurrent.Transport.Duplex(stream) } {
                heme_concurrent.serve_transport(mut server, .{}) ?? 2u8
            }
            stream.close_write()
            (code, peer.join_ok())
        }
        assert code == 0
        assert replies == 2
    }
}
```

`Duplex.pair(capacity)` reserves a limit of at least one byte **per direction**. If a conversation may exceed the limit, run the editor concurrently as well. `write` accepts a prefix and `write_all` waits for space. Use `close_write` to send EOF after the peer drains pending bytes. Use `close_read` to discard pending input and make the peer's next write fail with `BrokenPipe`. Either close wakes local and remote waiters for that direction. The opposite direction stays usable. Release both endpoints with `Duplex.close`.

## Serve a socket

The optional `heme_concurrent.net` package serves TCP and Unix-domain connections. Blood checks every function of a dependency against the capabilities granted to it, so sockets have a package of their own. An application that stays with `heme_concurrent.serve_stdio` never has to grant `.Net`. Use the same revision for all three packages.

```sh
blood pkg add https://github.com/Ameyanagi/heme-lsp.git \
  --name heme_concurrent.net --branch main --path runner/net --caps Stdio,Scheduler,Tty,Net --allow-ffi
```

| Provide | To serve |
| --- | --- |
| `heme_concurrent.net.Socket(stream)` | One connected TCP or Unix-domain stream socket |
| `heme_concurrent.net.Stdio` | Standard I/O, with faster large replies if the editor connected it through sockets |

Both work with every `serve_transport` function above. VS Code's language client can listen on a socket path or a local port and pass it to the server as `--pipe=PATH` or `--socket=PORT`. This entry point connects to either and otherwise serves standard I/O. A package that lists its own `caps` needs `.Net` there, and `.Env` to read the arguments. Using `heme_concurrent.net.Stdio` also needs `ffi: Ffi {}` in `package.blood` and `std.os.Libc` in `provide`, because inspecting standard output for an inherited socket wraps descriptor 1 with `std.os.from_raw`.

For a local VS Code extension, try `TransportKind.pipe` first. In one Linux test with the VS Code JSON-RPC client, a request over TCP loopback took about 41 ms when the client sent the frame header and body separately. The Unix socket path avoided that delay. Check your client and platform before choosing a transport.

```blood
// Connect to the editor if it is listening for this server.
priv fn dial(args: Vec<str>) -> Option<std.os.Fd> from {}
    needs { std.sys.Net, std.sys.Unix } fails { std.sys.IoError } {
    for arg in args {
        if (try std.text.strip_prefix(arg, "--pipe=")) is .Ok(path) { return .Some(std.sys.Unix.connect(path)?) }
        if (try std.text.strip_prefix(arg, "--socket=")) is .Ok(digits) {
            let port: Option<u16> = try std.num.parse_u16(digits)
            let .Some(port) = port else { fail std.sys.io(.Invalid, arg) }
            return .Some(std.sys.Net.connect(std.sys.SocketAddr.localhost(port), .None)?)
        }
    }
    .None
}

priv fn serve<S: std.Storable>(mut server: heme.Server<S>, args: Vec<str>) -> u8
    needs { std.sys.Net, std.sys.Unix, std.sys.Stdio, std.sys.Poll, std.os.Libc, std.tasks.Tasks }
    fails { std.sys.IoError, heme.FrameError, heme.ProtocolError } {
    let .Some(stream) = dial(args)? else {
        return provide { heme_concurrent.net.Stdio } { heme_concurrent.serve_transport(mut server, .{})? }
    }
    defer std.sys.Net.close_quiet(move stream)
    provide { heme_concurrent.net.Socket(stream) } { heme_concurrent.serve_transport(mut server, .{})? }
}

pub fn main() -> u8 {
    let .Ok(server) = try greeting_server() else { return 2 }
    provide { std.sys.Host, std.os.Libc, std.tasks.PoolTasks } { serve(mut server, std.os.args()) ?? 1u8 }
}
```

`Socket` borrows the descriptor and switches it to nonblocking mode. Your host opens or accepts the connection, checks who is on the other end and closes the descriptor afterwards. If you listen for editors yourself, give each accepted connection its own server. An editor that still sends when a TCP connection closes can miss the last reply. In that case call `std.sys.Net.shutdown_write(stream)` and wait for its EOF before closing.

Editors such as Neovim and Node-based clients can connect a server's standard I/O through socketpairs. `heme_concurrent.serve_stdio` writes up to 4 KiB at a time. On Linux the optional `Stdio` layer offers a socket the whole remaining buffer. Pipes, files and other systems keep the smaller writes. Both socket layers suppress `SIGPIPE` on Linux. On macOS use a `Socket` descriptor opened by `std.sys.Net` or `std.sys.Unix`, which set the socket's signal policy on creation.

In a checkout of this repository, compare the transports on your machine with this command.

```sh
blood test --frozen --release --show-output -k 'latency of a megabyte reply'
```

## Implement a transport

The reader and writer run on separate tasks. A blocked reader must leave the writer free to send replies. Both waits need to wake on task cancellation. A zero timeout probes readiness immediately.

| Operation | Contract |
| --- | --- |
| `wait_read(timeout_ns)` | Return `.Ready`, `.Hangup` or `.Timeout`. A hangup may leave readable bytes. A full input queue probes for hangup without consuming bytes. |
| `read(mut into)` | Append to the existing buffer and report the exact byte count. Zero signals EOF. Return `WouldBlock` if no bytes are ready. Leave the buffer untouched on failure. |
| `wait_write(timeout_ns)` | Return true if a write can make progress or report a broken pipe. Return false on timeout or interruption. |
| `write(bytes)` | Accept a nonempty prefix and return its length. Report `WouldBlock` only when no bytes were accepted. Report `BrokenPipe` on a closed peer and suppress `SIGPIPE`. |

`FdWatch.open_duplex(fd)` provides both waits for one descriptor and `FdWatch.open(input, output)` for two. Closing a watch releases its two pollers and leaves the descriptors to the host. The [socket layers](../runner/net/transport.blood) are a complete example.

The runner rejects inconsistent counts with `Invalid` and a zero-byte write with `BrokenPipe`. Partial writes reset the `stall_ms` timer. A slow peer that accepts no bytes within that budget causes `TimedOut`. A host cancelling its scope signals callbacks even during the disconnect grace period. Providers must [check for cancellation](architecture.md#scheduling-boundary) for the session to finish promptly.
