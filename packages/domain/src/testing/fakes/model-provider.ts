import type { ModelProvider, ProviderStatus, SupportedModel } from "../../ports/model-provider.ts";

/**
 * A provider of models faked for tests: it lists the models it was given and calls no one. #1225: with `statuses`, it
 * also says which providers it knows and whether each is ready, as the LLM gateway's catalog does.
 */
export class FakeModelProvider implements ModelProvider {
  private readonly models: SupportedModel[];
  readonly providerStatus?: () => Promise<ProviderStatus[]>;

  constructor(models: SupportedModel[], statuses?: ProviderStatus[]) {
    this.models = models;
    if (statuses) this.providerStatus = async () => statuses.map((status) => ({ ...status }));
  }

  async listModels(): Promise<SupportedModel[]> {
    return this.models.map((model) => ({ ...model }));
  }
}
