// `@types/node` declares the `node:sqlite` module only under the `node:` scheme, but tsgo
// resolves `node:` imports by stripping the prefix, so the bare `sqlite` name is never matched.
// This alias re-exposes the same declarations under the unprefixed name.
declare module "sqlite" {
  export * from "node:sqlite";
}
