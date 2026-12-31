---
"@thomasfosterau/effect-connect": minor
---

Accept `@thomasfosterau/effect-domain` 0.2 as a peer of `./Message` and `./Dispatch`, and no longer its bootstrap release 0.0.0.

**Breaking:** `Dispatch.CommitError` includes effect-domain's `StoredStateInvalid`, which `Dispatch`'s effects could already fail with on effect-domain 0.1: a stored message that no longer decodes. Code that handles every error of a dispatcher's `handle` by tag needs a case for it.
