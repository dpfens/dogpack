import { Component, computed, effect, input, model, signal, untracked } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import {
  DogConfigParamType,
  ADOG_PARAM_RANGES,
  ADogConfigParamType,
  ParamRange,
  ADOG_STYLE_PRESETS,
  ADoG
} from 'dogpack/dog';
import { DogComponent } from '../dog/dog';
import { ParamSliderComponent } from '../../ui/param-slider-component/param-slider-component';
import { WireDoGConfig, ADogConfig, ADogPreset, WireADoGConfig } from '../../../models/dog';
import { DogPreviewableComponent } from '../base';
import { DogFocusLabel } from '../../../services/dog/dog-service';
import { ADOG_EXTRA_PARAM_HINTS, withRange } from '../../content/pipeline-help-content';
import { presetFromLibrary } from '../../../utilities/dog';
import { toSignal } from '@angular/core/rxjs-interop';
import { ADoGPresetName, ChannelImage, LocalBaselineOptions } from 'dogpack';
import { parameterEstimation } from 'dogpack/preprocess';

type ThresholdType = 'Soft' | 'Hard';


@Component({
  selector: 'adog',
  imports: [DogComponent, ReactiveFormsModule, ParamSliderComponent],
  templateUrl: './adog.html',
  styleUrl: './adog.scss',
  providers: [],
})
export class ADogComponent extends DogPreviewableComponent<ADogConfig> {
  readonly paramRanges: Record<DogConfigParamType | ADogConfigParamType, ParamRange> =
    ADOG_PARAM_RANGES;

  readonly config = model<WireADoGConfig>({} as WireADoGConfig);

  private adogKeys: ADogConfigParamType[] = ['tau', 's', 'noiseScaleC', 'kernelSizeMultiplier'];

  readonly tau = this.rangeControl('tau');
  readonly s = this.rangeControl('s');
  readonly noiseScaleC = this.rangeControl('noiseScaleC');
  readonly kernelSizeMultiplier = this.rangeControl('kernelSizeMultiplier');

  private readonly tauValue = toSignal(this.tau.valueChanges, { initialValue: this.tau.value });
  readonly epsilonCeiling = computed(() => ADoG.getEpsilonCeiling(this.tauValue()));
  /**
   * paramRanges, but epsilon's hardMax/recommendedMax are pinned to the
   * current tau's ceiling (1 - tau) instead of the static
   * ADOG_PARAM_RANGES.epsilon.recommendedMax = 0.2, which is only
   * correct by coincidence at whatever tau it was tuned against.
   * Passed to <dog> in place of the raw paramRanges; every other slider
   * in this template still reads the static paramRanges directly, since
   * only epsilon depends on tau.
   */
  readonly dogRanges = computed<Record<DogConfigParamType, ParamRange>>(() => {
    const ceiling = ADoG.getEpsilonCeiling(this.tauValue());
    return {
      ...this.paramRanges,
      epsilon: {
        ...this.paramRanges.epsilon,
        hardMax: ceiling,
        recommendedMax: ceiling
      },
    };
  });

  private controlFor: Record<ADogConfigParamType, FormControl<number>> = {
    tau: this.tau,
    s: this.s,
    noiseScaleC: this.noiseScaleC,
    kernelSizeMultiplier: this.kernelSizeMultiplier,
  };

  readonly thresholdStrategyKey = signal<ThresholdType>('Soft');

  readonly thresholdOptions: { key: ThresholdType; label: string }[] = [
    { key: 'Soft', label: 'Soft' },
    { key: 'Hard', label: 'Hard' },
  ];

  // Presets are plain numeric param bags -- see ADogPreset in models/dog.ts.
  readonly presetNames = Object.keys(ADOG_STYLE_PRESETS) as ADoGPresetName[];
  readonly selectedPreset = signal<ADogPreset | null>(null);
  preset = input<ADogPreset | null>(null);
  private effectivePreset = computed(() => this.preset() ?? this.selectedPreset());

  __on_preset__ = effect(() => {
    const p = this.selectedPreset();
    if (!p) return;
    untracked(() => {
      for (const key of this.adogKeys) {
        const val = p[key];
        if (typeof val === 'number') {
          this.controlFor[key].setValue(val);
        }
      }
    });
  });

  protected focusLabel(): DogFocusLabel {
    return { kind: 'adog' };
  }

  private rangeControl(key: ADogConfigParamType): FormControl<number> {
    const r = this.paramRanges[key];
    return new FormControl<number>(r.default, {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.min(r.hardMin),
        Validators.max(r.hardMax),
      ],
    });
  }

  hint(key: ADogConfigParamType): string {
    return withRange(ADOG_EXTRA_PARAM_HINTS[key].hint, this.paramRanges[key]);
  }

  selectPreset(name: ADoGPresetName): void {
    const preset = ADOG_STYLE_PRESETS[name];
    this.selectedPreset.set(preset ? presetFromLibrary<ADogPreset>(preset) : null);
    if (name) this.analytics.trackDogPresetSelected('adog', name);
  }

  onConfig(config: WireDoGConfig) {
    // Merge the base DoG params + thresholdStrategy descriptor (from the
    // nested <dog> component) with the ADoG extras.
    const adogConfig: WireADoGConfig = {
      ...config,
      tau: this.tau.value,
      s: this.s.value,
      noiseScaleC: this.noiseScaleC.value,
      kernelSizeMultiplier: this.kernelSizeMultiplier.value,
    };
    console.log(adogConfig);
    this.config.set(adogConfig);
  }

  toModel(): ADogConfig {
    return { kind: 'config', type: 'adog', config: this.config() };
  }

  fromModel(model: ADogConfig): void {
    const c = model.config;
    this.config.set(c);

    // tau first in adogKeys: the epsilon ceiling derives from it, and
    // __validation_sync__ re-clamps once dogRanges() updates.
    for (const key of this.adogKeys) {
      const val = c[key];
      if (typeof val === 'number') this.controlFor[key].setValue(val);
    }

    this.restoreBase(c);
  }

  epsilonEstimator = async (src: ChannelImage, opts: LocalBaselineOptions) => {
    const result = await parameterEstimation.epsilon.adogLocalBaselineEstimate(src, { ...opts, tau: this.tau.value, s: this.s.value });
    return result;
  }
}
