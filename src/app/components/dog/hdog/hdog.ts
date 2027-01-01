import { afterNextRender, Component, computed, effect, inject, Injector, model, output, signal, untracked, viewChild } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import {
  ADOG_PARAM_RANGES,
  FDOG_PARAM_RANGES,
  HDOG_PARAM_RANGES,
  HDOG_STYLE_PRESETS,
  HDogConfigParamType,
  ParamRange,
} from 'dogpack/dog';
import { ChannelImage, HDoGPresetName } from 'dogpack';
import { FDogComponent } from '../fdog/fdog';
import { ADogComponent } from '../adog/adog';
import { ParamSliderComponent } from '../../ui/param-slider-component/param-slider-component';
import { DogModelProvider, HDogConfig, HDogPresetConfig, WireADoGConfig, WireFDoGConfig, WireHDoGConfig } from '../../../models/dog';
import { DoGService } from '../../../services/dog/dog-service';
import { HDOG_EXTRA_PARAM_HINTS, withRange } from '../../content/pipeline-help-content';
import { ApplicationAnalyticsService } from '../../../services/analytics/application-analytics.service';
import { presetFromLibrary } from '../../../utilities/dog';

@Component({
  selector: 'hdog',
  imports: [FDogComponent, ADogComponent, ReactiveFormsModule, ParamSliderComponent],
  templateUrl: './hdog.html',
  styleUrl: './hdog.scss',
  providers: [],
})
export class HDogComponent implements DogModelProvider<HDogConfig> {
  private static nextUid = 0;
  /** Keeps DOM ids unique when several instances are on the page. */
  readonly uid = HDogComponent.nextUid++;

  readonly fdogRanges = FDOG_PARAM_RANGES;
  readonly adogRanges = ADOG_PARAM_RANGES;
  readonly paramRanges: Record<HDogConfigParamType, ParamRange> = HDOG_PARAM_RANGES;

  readonly config = model<WireHDoGConfig>({} as WireHDoGConfig);

  readonly channelImage = output<ChannelImage>();
  readonly previewPending = signal(false);
  private readonly dogService = inject(DoGService);
  private readonly analytics = inject(ApplicationAnalyticsService);
  private readonly injector = inject(Injector);

  private fdogCmp = viewChild.required(FDogComponent);
  private adogCmp = viewChild.required(ADogComponent);

  readonly adogSecondaryScaleFactor = new FormControl<number>(
    this.paramRanges.adogSecondaryScaleFactor.default,
    {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.min(this.paramRanges.adogSecondaryScaleFactor.hardMin),
        Validators.max(this.paramRanges.adogSecondaryScaleFactor.hardMax),
      ],
    },
  );

  // Presets are plain param bags -- see HDogPresetConfig in models/dog.ts.
  readonly presetNames = Object.keys(HDOG_STYLE_PRESETS) as HDoGPresetName[];
  readonly selectedPreset = signal<HDogPresetConfig | null>(null);

  readonly fdogPreset = computed(() => this.selectedPreset()?.fdog ?? null);
  readonly adogPreset = computed(() => this.selectedPreset()?.adog ?? null);

  private scaleFactor = signal<number>(this.adogSecondaryScaleFactor.value);

  constructor() {
    this.adogSecondaryScaleFactor.valueChanges.subscribe((v) =>
      this.scaleFactor.set(v)
    );
  }

  __on_preset__ = effect(() => {
    const p = this.selectedPreset();
    if (!p) return;
    untracked(() => {
      if (typeof p.adogSecondaryScaleFactor === 'number') {
        this.adogSecondaryScaleFactor.setValue(p.adogSecondaryScaleFactor);
      }
    });
  });

  __on_nested_change__ = effect(() => {
    const fdog = this.fdogCmp().config();
    const adog = this.adogCmp().config();
    const scale = this.scaleFactor();
    untracked(() => {
      this.config.set({
        fdog,
        adog,
        adogSecondaryScaleFactor: scale,
      });
    });
  });

  hint(): string {
    return withRange(
      HDOG_EXTRA_PARAM_HINTS.adogSecondaryScaleFactor.hint,
      this.paramRanges.adogSecondaryScaleFactor,
    );
  }

  async runPreview(): Promise<void> {
    this.previewPending.set(true);
    const start = performance.now();
    try {
      const image = await this.dogService.run(this.toModel(), this.dogService.workingImage()!);
      if (image) this.channelImage.emit(image);
    } finally {
      this.previewPending.set(false);
      this.analytics.trackDogPreviewRun('hdog', performance.now() - start);
    }
  }

  selectPreset(name: HDoGPresetName): void {
    const preset = HDOG_STYLE_PRESETS[name];
    this.selectedPreset.set(preset ? presetFromLibrary<HDogPresetConfig>(preset) : null);
    if (name) this.analytics.trackDogPresetSelected('xdog', name);
  }

  toModel(): HDogConfig {
    return { kind: 'config', type: 'hdog', config: this.config() };
  }

  fromModel(model: HDogConfig): void {
    const c = model.config;

    if (typeof c.adogSecondaryScaleFactor === 'number') {
      this.adogSecondaryScaleFactor.setValue(c.adogSecondaryScaleFactor); // valueChanges updates scaleFactor
    }

    // viewChild.required() throws until the view exists, so always wait.
    afterNextRender(() => {
      // The wire type is Partial<...>, but __on_nested_change__ always writes full configs.
      if (c.fdog) {
        this.fdogCmp().fromModel({ kind: 'config', type: 'fdog', config: c.fdog as WireFDoGConfig });
      }
      if (c.adog) {
        this.adogCmp().fromModel({ kind: 'config', type: 'adog', config: c.adog as WireADoGConfig });
      }
    }, { injector: this.injector });
  }
}