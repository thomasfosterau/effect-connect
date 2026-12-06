# @thomasfosterau/effect-connect-domain

The adapter between effect-connect and effect-domain: the `Message` aggregate and the outbox consumer. The only package here that imports `@thomasfosterau/effect-domain` (a peer).

## Boundary

Imports the core through its published subpaths, and effect-domain; never a provider. The core never imports this package.

## Invariants

- **A message is recorded before it is sent.** `Dispatch.handle` queues it in its own transaction, sends outside any transaction, then records `sent` or `failed`; never send inside a transaction, which a retry would repeat.
- **Its id comes from the event** (`Dispatch.messageId`): aggregate, id, version, event index and position. A redelivered entry finds the same messages.
- **A message a provider accepted is never sent again** (`accepted`); a late `RecordSendFailed` is `Unchanged`. A crash between the provider accepting and the record can send one message twice: sends are at least once.
- **A retry sends the stored content**, not what the route answers now.
- **Entries of the `Message` aggregate itself send nothing**, so its own events never loop.
