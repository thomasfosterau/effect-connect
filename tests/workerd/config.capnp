# `workerd test` runs every `test` handler the `main` Worker exports. Its
# outbound fetches all go to the `origin` Worker (`globalOutbound`). The `smtp`
# Worker opens TCP connections, which a Worker can't answer, so it may reach
# loopback, where run.sh starts an SMTP server on free ports.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .main),
    (name = "origin", worker = .origin),
    (name = "smtp", worker = .smtp),
    (name = "loopback", network = (
      allow = ["local"],
      tlsOptions = (trustedCertificates = [embed ".build/cert.pem"]),
    )),
  ],
);

const main :Workerd.Worker = (
  modules = [(name = "worker.js", esModule = embed ".build/worker.js")],
  compatibilityDate = "2026-02-19",
  compatibilityFlags = ["nodejs_compat"],
  bindings = [(name = "ORIGIN", service = "origin")],
  globalOutbound = "origin",
);

const smtp :Workerd.Worker = (
  modules = [(name = "smtp.js", esModule = embed ".build/smtp.js")],
  compatibilityDate = "2026-02-19",
  bindings = [
    (name = "SMTP_PORT", fromEnvironment = "SMTP_PORT"),
    (name = "SMTPS_PORT", fromEnvironment = "SMTPS_PORT"),
    (name = "REPORT_PORT", fromEnvironment = "REPORT_PORT"),
  ],
  globalOutbound = "loopback",
);

const origin :Workerd.Worker = (
  modules = [(name = "origin.js", esModule = embed "origin.js")],
  compatibilityDate = "2026-02-19",
);
