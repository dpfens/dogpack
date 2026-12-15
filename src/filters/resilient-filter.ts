import type { ChannelImage, EdgeAwareFilterCore, EdgeAwareFilterCtor, FilterImage } from '../interfaces/base.js';

export abstract class ResilientEdgeAwareFilter<TOptions, TImage extends FilterImage = ChannelImage>
  implements EdgeAwareFilterCore<TOptions, TImage>
{
  private readonly failedBackends = new Set<EdgeAwareFilterCtor<TOptions, TImage>>();
  private instance: EdgeAwareFilterCore<TOptions, TImage>;
  private currentCtor: EdgeAwareFilterCtor<TOptions, TImage>;

  /**
   * Subclasses resolve their instance via `resolve()` *before* calling
   * this (in their own async static `create()`), then hand the result in
   * here. The constructor itself stays synchronous, as constructors must.
   */
  protected constructor(
    private readonly candidates: readonly EdgeAwareFilterCtor<TOptions, TImage>[],
    resolved: { instance: EdgeAwareFilterCore<TOptions, TImage>; ctor: EdgeAwareFilterCtor<TOptions, TImage> },
    private readonly config: Partial<TOptions>
  ) {
    this.instance = resolved.instance;
    this.currentCtor = resolved.ctor;
  }

  /**
   * Try each candidate in order, skipping unsupported ones. If a
   * candidate reports supported but throws on construction anyway
   * (isSupported() lied), move on to the next.
   */
  protected static async resolve<TOptions, TImage extends FilterImage = ChannelImage>(
    candidates: readonly EdgeAwareFilterCtor<TOptions, TImage>[],
    config: Partial<TOptions>
  ): Promise<{ instance: EdgeAwareFilterCore<TOptions, TImage>; ctor: EdgeAwareFilterCtor<TOptions, TImage> }> {
    for (const Ctor of candidates) {
      if (await Ctor.isSupported()) {
        try {
          return { instance: new Ctor(config), ctor: Ctor };
        } catch {
          continue;
        }
      }
    }
    throw new Error('No supported filter implementation available');
  }

  get backend() {
    return this.instance.backend;
  }

  dispose(): void {
    this.instance.dispose();
  }

  /**
   * Runs the current backend with the create()-time config merged under the
   * per-call options (per-call wins). Backends only ever see the `params`
   * argument of apply(), so without this merge the config passed to
   * create() was silently ignored.
   */
  async apply(input: TImage, options: Partial<TOptions>): Promise<TImage> {
    options = { ...this.config, ...options };
    let current = this.instance;
    while (true) {
      try {
        console.log(`${this.constructor.name}: Running ${current.backend}`);
        return await current.apply(input, options);
      } catch (err) {
        console.warn(`${this.constructor.name}: [${this.currentCtor.name}] process() failed, attempting fallback:`, err);
        const fallback = await this.demoteAndFindNext();
        if (!fallback) throw err;
        current = fallback;
      }
    }
  }

  private async demoteAndFindNext(): Promise<EdgeAwareFilterCore<TOptions, TImage> | null> {
    this.failedBackends.add(this.currentCtor);
    this.instance.dispose();
    for (const Ctor of this.candidates) {
      if (this.failedBackends.has(Ctor)) continue;
      if (await Ctor.isSupported()) {
        try {
          this.instance = new Ctor(this.config);
          this.currentCtor = Ctor;
          console.warn(`Falling back to ${Ctor.name}`);
          return this.instance;
        } catch (err) {
          console.warn(`[${Ctor.name}] construction failed despite isSupported():`, err);
          this.failedBackends.add(Ctor);
        }
      }
    }
    return null;
  }
}