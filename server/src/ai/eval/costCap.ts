import { ModelError, usageOfError, type ModelAdapter, type ModelResult, type ModelUsage, type StreamEnd, type StructuredRequest } from '../model'

/** What a paid eval run may spend, shared by every model in the run. */
export class Budget {
  spentUsd = 0
  /** The model that reported no price, since the cap can't hold without one. */
  unpriced: string | null = null

  constructor(readonly maxUsd: number) {}

  get reached(): boolean {
    return this.unpriced !== null || this.spentUsd >= this.maxUsd
  }

  add(usage: ModelUsage | undefined): void {
    if (!usage) return
    if (usage.costUsd === undefined) this.unpriced ??= usage.model
    else this.spentUsd += usage.costUsd
  }

  check(): void {
    if (this.unpriced !== null) throw new ModelError('provider_error', `No price is known for ${this.unpriced}, so the eval can't keep to its cost cap.`, false)
    if (this.spentUsd >= this.maxUsd) throw new ModelError('provider_error', `The eval reached its $${this.maxUsd.toFixed(2)} cost cap.`, false)
  }
}

/** An adapter that stops calling the model once the run's budget is spent. A call already started still finishes. */
export class CappedModel implements ModelAdapter {
  readonly streamJson?: (request: StructuredRequest<unknown>) => AsyncGenerator<string, StreamEnd, void>

  constructor(
    private readonly inner: ModelAdapter,
    private readonly budget: Budget,
  ) {
    // Only when the inner one streams: jsonText checks for streamJson to decide how to call.
    if (inner.streamJson) this.streamJson = (request) => this.stream(request)
  }

  get provider() {
    return this.inner.provider
  }

  get model() {
    return this.inner.model
  }

  async generate<T>(request: StructuredRequest<T>): Promise<ModelResult<T>> {
    this.budget.check()
    try {
      const result = await this.inner.generate(request)
      this.budget.add(result.usage)
      return result
    } catch (err) {
      this.budget.add(usageOfError(err))
      throw err
    }
  }

  private async *stream(request: StructuredRequest<unknown>): AsyncGenerator<string, StreamEnd, void> {
    this.budget.check()
    try {
      const end = yield* this.inner.streamJson!(request)
      this.budget.add(end.usage)
      return end
    } catch (err) {
      this.budget.add(usageOfError(err))
      throw err
    }
  }
}
