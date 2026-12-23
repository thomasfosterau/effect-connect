/** The part of the Workers runtime's `cloudflare:sockets` this package uses, so it needs no `@cloudflare/workers-types`. */
declare module "cloudflare:sockets" {
  export const connect: import("./workerSocket.ts").Connect;
}
