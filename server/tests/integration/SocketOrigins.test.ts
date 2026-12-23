import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { once } from "node:events";
import { createServer } from "node:http";
import { Server } from "socket.io";

import { socketOriginOptions } from "presentation/realtime/socketOriginOptions";
import {
  createClientSocket,
  waitForSocketConnectError
} from "tests/e2e/harness/SocketClientTestUtils";
import { connectSocket } from "tests/e2e/harness/SocketTestWait";
import { withTimeout } from "tests/e2e/harness/TestPromiseUtils";
import { TEST_TIMEOUTS } from "tests/utils/TestTimeouts";

describe("Socket.IO WebSocket origin checks", () => {
  const trusted = "https://app.example.test";
  const timeoutMs = TEST_TIMEOUTS.SOCKET_CONNECT_TIMEOUT_MS;
  const http = createServer();
  const io = new Server(http, { ...socketOriginOptions([trusted]), transports: ["websocket"] });
  let serverUrl: string;

  beforeAll(async () => {
    http.listen(0, "127.0.0.1");
    await withTimeout(once(http, "listening"), timeoutMs, "WebSocket origin server listen");
    const address = http.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a local TCP listener");
    }
    serverUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    const closed = once(http, "close");
    await withTimeout(
      Promise.all([closed, io.close()]),
      timeoutMs,
      "WebSocket origin server close"
    );
  });

  it.each([trusted, undefined])("accepts Origin %s", async (origin) => {
    const socket = createClientSocket(serverUrl);
    if (origin) {
      socket.io.opts.extraHeaders = { Origin: origin };
    }
    try {
      await connectSocket(socket, { client: origin ?? "native", serverUrl, timeoutMs });
      expect(socket.connected).toBe(true);
    } finally {
      socket.close();
    }
  });

  it("refuses a foreign origin during the WebSocket handshake", async () => {
    const socket = createClientSocket(serverUrl);
    socket.io.opts.extraHeaders = { Origin: "https://app.example.test:8443" };
    const onError = jest.fn();
    io.engine.once("connection_error", onError);
    try {
      const error = await waitForSocketConnectError(socket, "foreign", serverUrl);
      expect(error.message).toBe("websocket error");
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ code: 4, message: "Forbidden" })
      );
    } finally {
      io.engine.off("connection_error", onError);
      socket.close();
    }
  });
});
