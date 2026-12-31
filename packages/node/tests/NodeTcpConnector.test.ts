// SMTP and IMAP through the Node connector against scripted servers on loopback: real sockets, plain TCP.

import { describe, expect, layer } from "@effect/vitest";
import * as Imap from "@thomasfosterau/effect-connect/Imap";
import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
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
        port: Predicate.isNotNull(address) && !Predicate.isString(address) ? address.port : 0,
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

const answerImap = (line: string): string => {
  const [tag = "", ...rest] = line.split(" ");
  const command = rest.join(" ");
  if (tag === "DONE") return "* 2 EXISTS\r\nA4 OK idled\r\n";
  if (command === "IDLE") return "+ idling\r\n";
  if (command.startsWith("UID FETCH"))
    return `* 1 FETCH (UID 1 BODY[] {100000}\r\n${"x".repeat(100_000)})\r\n${tag} OK\r\n`;
  return `${command === "CAPABILITY" ? "* CAPABILITY IMAP4rev1 IDLE\r\n" : ""}${tag} OK\r\n`;
};

const ImapServerLive = Layer.effect(
  Server,
  Effect.acquireRelease(
    Effect.callback<Net.Server>((resume) => {
      const server = Net.createServer((socket) => {
        const state = { buffer: "" };
        socket.write("* OK ready\r\n");
        socket.on("data", (chunk) => {
          state.buffer += chunk.toString("latin1");
          const parts = state.buffer.split("\r\n");
          state.buffer = parts.pop() ?? "";
          parts.forEach((line) => socket.write(answerImap(line)));
        });
      });
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  ).pipe(
    Effect.map((server) => {
      const address = server.address();
      return {
        port: Predicate.isNotNull(address) && !Predicate.isString(address) ? address.port : 0,
        lines: [],
      };
    }),
  ),
);

describe("NodeTcpConnector with IMAP", () => {
  layer(Layer.merge(ImapServerLive, NodeTcpConnector.layer()), { excludeTestServices: true })(
    (it) => {
      it.effect("reads a literal over many chunks, and goes on after an interrupted idle", () =>
        Effect.gen(function* () {
          const { port } = yield* Server;
          const session = yield* Imap.connect({
            host: "127.0.0.1",
            port,
            security: "none",
            auth: { mechanism: "login", username: "ada", password: Redacted.make("secret") },
          });
          expect(yield* Effect.timeoutOption(session.idle, "50 millis")).toEqual(Option.none());
          const body = yield* session.body(1);
          expect(Option.map(body, (bytes) => bytes.length)).toEqual(Option.some(100_000));
          expect((yield* session.poll).exists).toBe(2);
        }).pipe(Effect.scoped),
      );
    },
  );
});
