import type { ModelProvider, SupportedModel } from "../../ports/model-provider.ts";

/** A provider of models faked for tests: it lists the models it was given and calls no one. */
export class FakeModelProvider implements ModelProvider {
  private readonly models: SupportedModel[];

  constructor(models: SupportedModel[]) {
    this.models = models;
  }

  async listModels(): Promise<SupportedModel[]> {
    return this.models.map((model) => ({ ...model }));
  }
}
