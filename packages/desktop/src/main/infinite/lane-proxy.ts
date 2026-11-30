/**
 * A stable loopback proxy in front of WARP, with a connection epoch.
 *
 * The sidecar keeps HTTP connections alive. Rotating WARP changes the exit, but an idle
 * pooled socket still points at the old peer and the provider sees the previous address
 * even though the trace probe reports the new one. Restarting the sidecar would drop those
 * sockets, and it also tears down the window in the middle of a turn. This proxy owns the
 * sockets instead: `reset()` destroys every client and upstream pair without moving the
 * port the app and the sidecar already use, so the next request opens a new tunnel.
 */
import { createServer, connect, type Server, type Socket } from "node:net"

const MAX_HEADER = 16 * 1024

export class LaneProxy {
  #server: Server | null = null
  #port = 0
  #sockets = new Set<Socket>()
  #upstream = 40000

  get endpoint() {
    return this.#port ? `http://127.0.0.1:${this.#port}` : ""
  }

  async start(port: number, upstream = 40000): Promise<string> {
    this.#upstream = upstream
    if (this.#server && this.#port === port) return this.endpoint
    this.close()

    const server = createServer((client) => this.#plain(client))
    server.on("connect", (request, client, head) => this.#tunnel(request.url ?? "", client, head))

    await new Promise<void>((resolve) => {
      const ready = () => resolve()
      server.listen(port, "127.0.0.1", ready)
      server.once("error", ready)
    })
    const address = server.address()
    if (!address || typeof address === "string") {
      server.close()
      return ""
    }
    this.#server = server
    this.#port = address.port
    return this.endpoint
  }

  /** Drop every tunnel. The listener stays up; the next CONNECT opens a fresh one. */
  reset() {
    for (const socket of this.#sockets) socket.destroy()
    this.#sockets.clear()
  }

  close() {
    this.reset()
    this.#server?.close()
    this.#server = null
    this.#port = 0
  }

  #track(candidate: Socket) {
    this.#sockets.add(candidate)
    candidate.once("close", () => this.#sockets.delete(candidate))
  }

  #upstreamSocket() {
    const socket = connect({ host: "127.0.0.1", port: this.#upstream })
    this.#track(socket)
    return socket
  }

  /** Plain HTTP proxy requests carry an absolute URL; forward the first header whole. */
  #plain(client: Socket) {
    this.#track(client)
    let header = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      header = Buffer.concat([header, chunk])
      const end = header.indexOf("\r\n\r\n")
      if (end < 0) {
        if (header.length > MAX_HEADER) client.destroy()
        return
      }
      client.off("data", onData)
      const upstream = this.#upstreamSocket()
      upstream.once("connect", () => {
        upstream.write(header.subarray(0, end + 4))
        const rest = header.subarray(end + 4)
        if (rest.length) upstream.write(rest)
        client.pipe(upstream)
        upstream.pipe(client)
      })
      upstream.once("error", () => client.destroy())
    }
    client.on("data", onData)
    client.once("error", () => client.destroy())
  }

  #tunnel(target: string, client: Socket, head: Buffer) {
    this.#track(client)
    if (!target) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n")
      return
    }
    const upstream = this.#upstreamSocket()
    let pending = Buffer.alloc(0)
    let opened = false

    const fail = () => {
      if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
      upstream.destroy()
      client.destroy()
    }

    const onData = (chunk: Buffer) => {
      if (opened) return
      pending = Buffer.concat([pending, chunk])
      const end = pending.indexOf("\r\n\r\n")
      if (end < 0) {
        if (pending.length > MAX_HEADER) fail()
        return
      }
      const status = pending.subarray(0, pending.indexOf("\r\n")).toString("latin1")
      if (!/^HTTP\/1\.[01] 200\b/.test(status)) {
        fail()
        return
      }
      opened = true
      upstream.off("data", onData)
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      if (head.length) upstream.write(head)
      const rest = pending.subarray(end + 4)
      if (rest.length) client.write(rest)
      client.pipe(upstream)
      upstream.pipe(client)
    }

    upstream.once("connect", () => {
      upstream.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)
    })
    upstream.on("data", onData)
    upstream.once("error", fail)
    client.once("error", () => {
      upstream.destroy()
      client.destroy()
    })
  }
}