# Serving a byte stream

Use `heme_concurrent.serve_transport` when the host supplies a connected byte stream. The same runner handles framing, cancellation, queue limits, editor replies and shutdown for stdio and custom streams. For an application that already handles complete JSON bodies, `server.handle(body)?` returns the outgoing bodies in order. Check `server.exit_code()` after each call.

| Session | Standard I/O | Supplied `Transport` |
| --- | --- | --- |
| One callback at a time | `serve_stdio` | `serve_transport` |
| [Parallel reads](parallel.md) already registered | `serve_registered` | `serve_transport_registered` |
| Register parallel reads and serve | `serve_parallel` | `serve_transport_parallel` |
| [Share a provider index](indexed-reads.md) | `serve_snapshot` | `serve_transport_snapshot` |

The standard I/O entry points supply `Transport.Stdio()`. Each pair accepts the same arguments and returns the same exit code or error. A host supplying its own transport provides `std.tasks.Tasks` and `heme_concurrent.Transport`. Each connection needs its own server.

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

## Adapt a connected socket

Grant `.Net` to the package that owns the sockets. The runner still needs just `.Stdio`, `.Scheduler` and `.Tty`. For example, provide this layer around `serve_transport` for a nonblocking TCP or Unix-domain stream socket.

```blood
namespace threaded

priv layer SocketTransport(fd: std.os.Fd): heme_concurrent.Transport
    needs { std.sys.Net, std.sys.Poll } fails { std.sys.IoError } {
    let watch: heme_concurrent.FdWatch = heme_concurrent.FdWatch.open_duplex(fd)?
    defer heme_concurrent.FdWatch.close_quiet(move watch)
    fn wait_read(timeout_ns: Option<u64>) -> heme_concurrent.ReadReady fails { std.sys.IoError } {
        watch.wait_read(timeout_ns)?
    }
    fn read(mut into: std.bytes.Bytes) -> u64 fails { std.sys.IoError } {
        std.sys.Net.recv_upto(fd, mut into, 65536)?
    }
    fn wait_write(timeout_ns: u64) -> bool fails { std.sys.IoError } {
        watch.wait_write(timeout_ns)?
    }
    fn write(bytes: [u8]) -> u64 fails { std.sys.IoError } {
        std.sys.Net.send_vectored2(fd, bytes, b"")?
    }
}

@tag("native")
test "the adapter borrows a connected socket" {
    provide { std.sys.Host } {
        let (stream, peer) = std.sys.Unix.pair_nonblocking()?
        defer std.sys.Net.close_quiet(move stream)
        defer std.sys.Net.close_quiet(move peer)
        provide { SocketTransport(stream) } {
            assert heme_concurrent.Transport.wait_write(1000000000)?
            assert heme_concurrent.Transport.write(b"hi")? == 2
        }
        let buf = std.bytes.Bytes.new()
        assert std.sys.Net.recv(peer, mut buf)? == 2
        assert buf.to_str()? == "hi"
    }
}
```

`FdWatch.open_duplex(fd)` watches both directions independently. Use `FdWatch.open(input, output)` for separate descriptors. Closing a watch releases the two pollers. The host owns the descriptors and handles accepting connections, setting nonblocking mode, authentication and closing sockets.

## Implement a transport

The reader and writer run on separate tasks. A blocked reader must leave the writer free to send replies. Both waits need to wake on task cancellation. A zero timeout probes readiness immediately.

| Operation | Contract |
| --- | --- |
| `wait_read(timeout_ns)` | Return `.Ready`, `.Hangup` or `.Timeout`. A hangup may leave readable bytes. A full input queue probes for hangup without consuming bytes. |
| `read(mut into)` | Append to the existing buffer and report the exact byte count. Zero signals EOF. Return `WouldBlock` if no bytes are ready. Leave the buffer untouched on failure. |
| `wait_write(timeout_ns)` | Return true if a write can make progress or report a broken pipe. Return false on timeout or interruption. |
| `write(bytes)` | Accept a nonempty prefix and return its length. Report `WouldBlock` only when no bytes were accepted. Report `BrokenPipe` on a closed peer and suppress `SIGPIPE`. |

The runner rejects inconsistent counts with `Invalid` and a zero-byte write with `BrokenPipe`. Partial writes reset the `stall_ms` timer. A slow peer that accepts no bytes within that budget causes `TimedOut`. A host cancelling its scope signals callbacks even during the disconnect grace period. Providers must [check for cancellation](architecture.md#scheduling-boundary) for the session to finish promptly.
