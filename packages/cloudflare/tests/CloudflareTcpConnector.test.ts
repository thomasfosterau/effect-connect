// Outside Workers only: tests/workerd sends through the connector where it runs.

import { describe, expect, layer } from "@effect/vitest";
import { TcpConnector } from "@thomasfosterau/effect-connect/TcpConnector";
import * as Effect from "effect/Effect";
import { CloudflareTcpConnector } from "../src/index.ts";

describe("CloudflareTcpConnector", () => {
  layer(CloudflareTcpConnector.layer())((it) => {
    it.effect("loads outside Workers, and fails when it dials", () =>
      Effect.gen(function* () {
        const connector = yield* TcpConnector;
        const socket = yield* connector.connect({ host: "mail.test", port: 587, tls: false });
        const error = yield* Effect.flip(Effect.scoped(socket.reader));
        expect(error.reason._tag).toBe("SocketOpenError");
      }),
    );
  });
});
