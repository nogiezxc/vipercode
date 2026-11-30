import { describe, expect, test } from "bun:test"
import { createServer, connect, type Socket } from "node:net"
import { LaneProxy } from "./lane-proxy"

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("lane proxy", () => {
  test("carries CONNECT bytes and drops the tunnel on reset", async () => {
    const upstream = createServer((socket) => {
      let header = ""
      const onData = (chunk: Buffer) => {
        header += chunk.toString("latin1")
        if (!header.includes("\r\n\r\n")) return
        socket.off("data", onData)
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        socket.on("data", (body) => socket.write("echo:" + body.toString()))
      }
      socket.on("data", onData)
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    const address = upstream.address()
    if (!address || typeof address === "string") throw new Error("upstream did not bind")

    const proxy = new LaneProxy()
    const endpoint = await proxy.start(0, address.port)
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    const port = Number(new URL(endpoint).port)
    const socket: Socket = connect({ host: "127.0.0.1", port })
    let received = ""
    socket.on("data", (chunk) => (received += chunk.toString()))
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
    socket.write("CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\n\r\n")
    await wait(30)
    expect(received).toContain("200 Connection Established")
    socket.write("ping")
    await wait(30)
    expect(received).toContain("echo:ping")

    proxy.reset()
    await wait(30)
    expect(socket.destroyed || socket.readyState === "closed").toBe(true)
    proxy.close()
    upstream.close()
  })
})