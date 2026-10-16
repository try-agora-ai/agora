import { expect, it } from "vitest";
import { FakeModelProvider } from "../../testing/fakes/model-provider.ts";
import { listSupportedModels } from "./models.ts";

// fails if: the catalog offers the models of only one provider, or changes what a provider listed
it("offers the models of every provider, in the order of the providers", async () => {
  const first = new FakeModelProvider([{ id: "a-1", name: "A one", provider: "a" }]);
  const second = new FakeModelProvider([
    { id: "b-1", name: "B one", provider: "b" },
    { id: "b-2", name: "B two", provider: "b" },
  ]);

  expect(await listSupportedModels({ modelProviders: [first, second] })).toEqual([
    { id: "a-1", name: "A one", provider: "a" },
    { id: "b-1", name: "B one", provider: "b" },
    { id: "b-2", name: "B two", provider: "b" },
  ]);
});
