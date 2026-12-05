import Resolver from "@forge/resolver";

const resolver = new Resolver();

resolver.define("getBootstrapStatus", async () => {
  return {
    app: "CargoPivot",
    ready: true,
    phase: 1
  };
});

export const handler = resolver.getDefinitions();
