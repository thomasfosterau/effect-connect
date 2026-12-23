// The SMTP server the Worker under test connects to over TCP, plain with
// STARTTLS on one port and implicit TLS on another. It runs in Node beside
// workerd (run.sh), prints both ports, and serves what each session sent over
// HTTP on a third: `GET /<name>` answers the lines of the session that said
// `EHLO <name>`, so each test names itself in its EHLO.
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as tls from "node:tls";

const [certFile, keyFile] = process.argv.slice(2);
const identity = { cert: readFileSync(certFile), key: readFileSync(keyFile) };
const transcripts = {};

const answer = (verb, secure) =>
  ({
    EHLO: `250-mail.test\r\n${secure ? "250 AUTH PLAIN" : "250 STARTTLS"}`,
    STARTTLS: "220 go",
    AUTH: "235 ok",
    DATA: "354 go",
    QUIT: "221 bye",
  })[verb] ?? "250 ok";

const serve = (socket, session) => {
  let buffer = "";
  let inData = false;
  const secure = socket instanceof tls.TLSSocket;
  const onData = (chunk) => {
    buffer += chunk.toString("latin1");
    const lines = buffer.split("\r\n");
    buffer = lines.pop();
    for (const line of lines) {
      const verb = line.split(" ")[0];
      if (!inData && verb === "EHLO") session.name = line.slice(5);
      const seen = (transcripts[session.name] ??= []);
      seen.push(`${secure ? "tls" : "plain"} ${line}`);
      if (inData) {
        if (line !== ".") continue;
        inData = false;
        socket.write("250 queued\r\n");
        continue;
      }
      socket.write(`${answer(verb, secure)}\r\n`);
      if (verb === "DATA") inData = true;
      if (verb === "QUIT") socket.end();
      if (verb === "STARTTLS") {
        socket.off("data", onData);
        const upgraded = new tls.TLSSocket(socket, { ...identity, isServer: true });
        upgraded.on("error", () => socket.destroy());
        serve(upgraded, session);
        return;
      }
    }
  };
  socket.on("data", onData);
};

const greet = (socket) => {
  socket.on("error", () => socket.destroy());
  socket.write("220 mail.test ESMTP\r\n");
  serve(socket, { name: "" });
};

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

const ports = await Promise.all([
  listen(net.createServer(greet)),
  listen(tls.createServer(identity, greet).on("tlsClientError", () => {})),
  listen(
    http.createServer((request, response) =>
      response.end(JSON.stringify(transcripts[request.url.slice(1)] ?? [])),
    ),
  ),
]);
console.log(ports.join(" "));
