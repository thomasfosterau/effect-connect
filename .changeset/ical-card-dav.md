---
"@thomasfosterau/effect-ical": minor
---

Add `CardDav`, a CardDAV client on top of `WebDav`: `listAddressBooks`, `makeAddressBook` and `updateAddressBook`; `getCard`, `getCards` and `queryCards`; `createCard` and `updateCard`, which never replace a card that has changed and write the vCard version the server takes. It is only at its own subpath, `@thomasfosterau/effect-ical/CardDav`, and needs the optional peer `@thomasfosterau/effect-xml`.

`DavXml` gains `addressBookDescription`, `supportedAddressData` and `maxResourceSize`, and `WebDav` gains `normalizeUrl` and `resolveUrl`.
