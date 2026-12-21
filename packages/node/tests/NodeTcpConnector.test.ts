// SMTP through the Node connector against a scripted server on loopback: a real socket, plain TCP.

import { describe, expect, layer } from "@effect/vitest";
import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as P from "effect/Predicate";
import * as Net from "node:net";
import { NodeTcpConnector } from "../src/index.ts";

class Server extends Context.Service<
  Server,
  { readonly port: number; readonly lines: ReadonlyArray<string> }
>()("test/Server") {}

const answerTo = (line: string, inData: boolean): string => {
  if (inData) return line === "." ? "250 queued" : "";
  const verb = (line.split(" ")[0] ?? "").toUpperCase();
  if (verb === "EHLO") return "250-mail.test\r\n250 8BITMIME";
  if (verb === "DATA") return "354 go";
  if (verb === "QUIT") return "221 bye";
  return "250 ok";
};

const ServerLive = Layer.effect(
  Server,
  Effect.acquireRelease(
    Effect.callback<{ readonly server: Net.Server; readonly lines: Array<string> }>((resume) => {
      const lines: Array<string> = [];
      const server = Net.createServer((socket) => {
        const state = { buffer: "", inData: false };
        socket.write("220 mail.test ESMTP\r\n");
        socket.on("data", (chunk) => {
          state.buffer += chunk.toString("latin1");
          const parts = state.buffer.split("\r\n");
          state.buffer = parts.pop() ?? "";
          parts.forEach((line) => {
            lines.push(line);
            const answer = answerTo(line, state.inData);
            if (answer.startsWith("354")) state.inData = true;
            if (answer.startsWith("250 queued")) state.inData = false;
            if (answer !== "") socket.write(`${answer}\r\n`);
            if (answer.startsWith("221")) socket.end();
          });
        });
      });
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed({ server, lines })));
    }),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  ).pipe(
    Effect.map(({ server, lines }) => {
      const address = server.address();
      return {
        port: P.isNotNull(address) && !P.isString(address) ? address.port : 0,
        lines,
      };
    }),
  ),
);

describe("NodeTcpConnector", () => {
  layer(Layer.merge(ServerLive, NodeTcpConnector.layer({ openTimeout: "2 seconds" })))((it) => {
    it.effect("carries an SMTP session over a real socket", () =>
      Effect.gen(function* () {
        const { port, lines } = yield* Server;
        const reply = yield* Smtp.send(
          { host: "127.0.0.1", port, security: "none" },
          { from: "ada@example.com", to: ["grace@example.com"] },
          new TextEncoder().encode("Subject: Hi\r\n\r\nHello"),
        );
        expect(reply.code).toBe(250);
        expect(lines).toEqual([
          "EHLO localhost",
          "MAIL FROM:<ada@example.com>",
          "RCPT TO:<grace@example.com>",
          "DATA",
          "Subject: Hi",
          "",
          "Hello",
          ".",
          "QUIT",
        ]);
      }),
    );

    it.effect("fails as unreachable when nothing listens", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          Smtp.send(
            { host: "127.0.0.1", port: 1, security: "none" },
            { from: "ada@example.com", to: ["grace@example.com"] },
            new TextEncoder().encode("Subject: Hi\r\n\r\nHello"),
          ),
        );
        expect(error.reason).toBe("Unreachable");
      }),
    );
  });
});

describe("NodeTcpConnector with its defaults", () => {
  layer(Layer.merge(ServerLive, NodeTcpConnector.layer()))((it) => {
    it.effect("fails as unreachable when the server can't complete a TLS handshake", () =>
      Effect.gen(function* () {
        const { port } = yield* Server;
        const reasons = yield* Effect.forEach(
          ["127.0.0.1", "localhost"],
          (host) =>
            Effect.map(
              Effect.flip(
                Smtp.send(
                  { host, port, security: "tls" },
                  { from: "ada@example.com", to: ["grace@example.com"] },
                  new TextEncoder().encode("Subject: Hi\r\n\r\nHello"),
                ),
              ),
              (error) => error.reason,
            ),
          { concurrency: 1 },
        );
        expect(reasons).toEqual(["Unreachable", "Unreachable"]);
      }),
    );
  });
});
