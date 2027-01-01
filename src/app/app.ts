import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Meta, Title } from '@angular/platform-browser';

import { WorkbenchComponent } from './components/ui/workbench/workbench';
import { SourceMediaService } from './services/source-media/source-media-service';
import { ApplicationAnalyticsService } from './services/analytics/application-analytics.service';
import { GoogleAnalyticsService } from './services/analytics/google-analytics.service';
import { VERSION } from './version';
import { WebGpuService } from './services/webgpu/webgpu-service';
import { ImageGridComponent } from "./components/content/image-grid/image-grid.component";
import { ProcessingExample } from './models/content';

/** Canonical URL of the app - update if the domain/path ever changes. */
const APP_PATH = '/dogpack/';
const APP_URL = `https://dougfenstermacher.com${APP_PATH}`;
const APP_TITLE = 'DoG Studio - Free Browser-Based Line Art & Screentone Tool';
const APP_DESCRIPTION =
  'Free browser-based tool for turning photos into line art, ink illustration, and screentone using XDoG, FDoG, ADoG, and HDoG. Nothing uploaded, no account.';
/**
 * Social preview image. Unset for now - a broken og:image is worse than none, since it can
 * make link previews show nothing at all instead of falling back gracefully. Once you have
 * a real image (ideally a before/after sample, 1200x630), set this and re-add the og:image /
 * twitter:image tags in setSeoTags() below, and switch twitter:card back to 'summary_large_image'.
 */
const APP_OG_IMAGE: string | null = null;

@Component({
  selector: 'app-root',
  imports: [WorkbenchComponent, ImageGridComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class AppComponent implements OnInit {
  private readonly sourceMediaService = inject(SourceMediaService);
  private readonly analytics = inject(ApplicationAnalyticsService);
  private readonly googleAnalytics = inject(GoogleAnalyticsService);
  private readonly titleService = inject(Title);
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  private readonly webgpu = inject(WebGpuService);

  /** null = show the landing/ornamentation; set = show the workbench. */
  readonly sourceMedia = this.sourceMediaService.media;
  readonly error = this.sourceMediaService.error;

  readonly repository = VERSION.repository;
  readonly version = VERSION.version;
  /** SPDX license identifier from package.json (e.g. "Apache-2.0"). */
  readonly license = VERSION.license;
  readonly licenseUrl = `https://spdx.org/licenses/${encodeURIComponent(VERSION.license)}.html`;
  dateTimeFormatter = new Intl.DateTimeFormat(Intl.DateTimeFormat().resolvedOptions().locale, { dateStyle: 'short', timeStyle: 'short' });
  rawBuildDate = VERSION.buildDate;
  buildDate = this.dateTimeFormatter.format(new Date(VERSION.buildDate));

  /** Purely local UI state for the dropzone hover style - doesn't belong in the service. */
  readonly isDragging = signal(false);

  /**
   * True once we've finished checking and WebGPU is *not* usable (unsupported,
   * no adapter, or a request/device-loss error). Stays false while the check
   * is still in flight so we don't flash a warning before we know either way.
   * Processing falls back to a much slower path in this case (~60s vs. <1s
   * per image), so we warn the user up front.
   */
  readonly showGpuWarning = computed(() => {
    const status = this.webgpu.status();
    return status === 'unsupported' || status === 'no-adapter' || status === 'error';
  });

  ngOnInit(): void {
    this.setSeoTags();
    this.injectStructuredData();
    this.googleAnalytics.trackPageView(APP_PATH, APP_TITLE);
    void this.webgpu.initialize();
  }

  /** Static title/meta/OG/Twitter tags. Safe to set once - this app has no per-route content. */
  private setSeoTags(): void {
    this.titleService.setTitle(APP_TITLE);

    this.meta.updateTag({ name: 'description', content: APP_DESCRIPTION });
    this.meta.updateTag({
      name: 'keywords',
      content:
        'photo to line art, photo to sketch converter, coloring page generator, ControlNet lineart preprocessor, Canny alternative, manga screentone generator, XDoG, FDoG, ADoG, HDoG, laser engraving image converter',
    });

    this.meta.updateTag({ property: 'og:title', content: APP_TITLE });
    this.meta.updateTag({ property: 'og:description', content: APP_DESCRIPTION });
    this.meta.updateTag({ property: 'og:type', content: 'website' });
    this.meta.updateTag({ property: 'og:url', content: APP_URL });

    // 'summary' works with no image; switch to 'summary_large_image' once APP_OG_IMAGE is set.
    this.meta.updateTag({ name: 'twitter:card', content: 'summary' });
    this.meta.updateTag({ name: 'twitter:title', content: APP_TITLE });
    this.meta.updateTag({ name: 'twitter:description', content: APP_DESCRIPTION });

    if (APP_OG_IMAGE) {
      this.meta.updateTag({ property: 'og:image', content: APP_OG_IMAGE });
      this.meta.updateTag({ name: 'twitter:image', content: APP_OG_IMAGE });
      this.meta.updateTag({ name: 'twitter:card', content: 'summary_large_image' });
    }

    this.setCanonicalLink();
  }

  /** Angular's Meta service doesn't manage <link> tags, so this is done by hand. */
  private setCanonicalLink(): void {
    let link = this.document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = this.document.createElement('link');
      link.setAttribute('rel', 'canonical');
      this.document.head.appendChild(link);
    }
    link.setAttribute('href', APP_URL);
  }

  /**
   * JSON-LD structured data: a WebApplication entry describing the tool, plus a FAQPage
   * entry built from the existing FAQ accordion content so it's eligible for FAQ rich
   * results without duplicating the copy.
   */
  private injectStructuredData(): void {
    const webApplication = {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      '@id': `${APP_URL}#app`,
      name: 'DoG Studio',
      url: APP_URL,
      description: APP_DESCRIPTION,
      applicationCategory: 'DesignApplication',
      operatingSystem: 'Any (runs in browser)',
      browserRequirements: 'Requires JavaScript. WebGPU recommended for speed.',
      softwareVersion: VERSION.version,
      dateModified: new Date(VERSION.buildDate).toISOString(),
      license: this.licenseUrl,
      isAccessibleForFree: true,
      image: `${APP_URL}assets/images/dog/fdog.webp`,
      author: {
        '@type': 'Person',
        name: 'Doug Fenstermacher',
        url: 'https://dougfenstermacher.com/',
      },
      sameAs: 'https://github.com/dpfens/dogpack',
      featureList: [
        // What you can make
        'Turn photos into line art and pen-and-ink style illustrations',
        'Create manga and comic screentone shading',
        'Make coloring book pages from photos',
        'Make sketch and underpainting guides for drawing and painting',
        'Map shadows and values as a painting reference',

        // How you control it
        'Adjust line detail, contrast and shading density',
        'Clean up noisy photos with ready-made presets',
        'Combine lines and shading using layers and blend modes',
        'Export line and shading layers for Procreate, Photoshop or Clip Studio',

        // What it works with
        'Works with PNG, JPG and WebP images and MP4 and MOV video',
        'Free, no account',
        'photos/videos stay on your device and are never uploaded',
        'No generative AI: the same image and settings give the same result',
      ],
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    };

    const faqPage = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: this.faqs.flatMap((section) =>
        section.items.map((item) => ({
          '@type': 'Question',
          name: item.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: this.stripHtml(item.answer),
          },
        })),
      ),
    };

    this.upsertJsonLd('ld-web-application', webApplication);
    this.upsertJsonLd('ld-faq-page', faqPage);
  }

  private upsertJsonLd(id: string, data: unknown): void {
    let script = this.document.getElementById(id) as HTMLScriptElement | null;
    if (!script) {
      script = this.document.createElement('script');
      script.id = id;
      script.type = 'application/ld+json';
      this.document.head.appendChild(script);
    }
    script.text = JSON.stringify(data);
  }

  /** FAQ answers are rendered via innerHTML in the template, so strip any markup before use in JSON-LD. */
  private stripHtml(value: string): string {
    return value.replace(/<[^>]*>/g, '');
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      this.sourceMediaService.loadFile(file);
      this.analytics.trackImageUploaded(file.size, 'drop');
    }
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      this.sourceMediaService.loadFile(file);
      this.analytics.trackImageUploaded(file.size, 'browse');
    }
    // Allow re-selecting the same file later.
    input.value = '';
  }

  /** Drop back to the landing screen and pick a different image. */
  reset(): void {
    this.sourceMediaService.reset();
  }

  readonly faqs = [
    {
      name: "General",
      items: [
        {
          "question": "Is this AI?",
          "answer":  "No. There's no model and no training data. The app blurs your image twice by different amounts and compares the two. Where they differ, there's an edge; where they match, the area is flat. The same image with the same settings always gives the same result, and everything runs in your browser."
        }
      ]
    },
    {
      "name": "Choosing an algorithm",
      "items": [
        {
          "question": "What's the difference between XDoG, FDoG, ADoG, and HDoG?",
          "answer": "XDoG is the fast, basic option for drawing lines. FDoG follows the direction of edges, so lines come out smoother and more connected, especially in noisy or textured areas. ADoG creates shading instead of lines, with denser dots in darker areas. HDoG combines FDoG lines with ADoG shading in one image."
        },
        {
          "question": "Which one should I use for a portrait vs. a landscape?",
          "answer": "Faces benefit from FDoG or HDoG. The flow-aligned blur keeps contours (jawlines, eyes) coherent instead of noisy. Landscapes with lots of fine texture (foliage, water) often look better with ADoG or HDoG, since XDoG/FDoG alone can't represent the tonal gradients of sky or shadow."
        },
        {
          "question": "My image looks noisy or grainy.  Which algorithm handles that best?",
          "answer": "First, I would use heavier preprocessing, as that smooths out unwanted details. If you want the produce image to have a flow to it, try FDoG. It smooths along the direction of each edge, which reduces the ragged, broken lines that plain XDoG can produce in grainy areas."
        },
        {
          "question": "Can I combine multiple algorithms on the same image?",
          "answer": "Yes, that's essentially what HDoG is under the hood: an FDoG pass for lines, an ADoG pass for tone, combined pixel-by-pixel. The ability to add layers and blending function lets you build the same kind of composite manually (e.g., stack an FDoG layer over an ADoG layer with a Multiply/Darken blend)."
        }
      ]
    },
    {
      "name": "Parameters",
      "items": [
        {
          "question": "Why does my HDoG output look thin in the darkest shadows even with high density settings?",
          "answer": "HDoG's dots need space between them, which limits how dark an area can look. To help, HDoG adds a second shading pass for the darkest areas. Deep shadow focus (default 4) controls how tightly that pass sticks to them: higher keeps it to the very darkest spots, lower spreads it further. If shadows still look sparse, try lowering it."
        },
        {
          "question": "Why do Edge hardness and Ink amount sometimes seem to do very little?",
          "answer": "When Edge hardness is low, white fades into black very gradually, so changing Ink amount shifts the shading only slightly. Raise Edge hardness to see a clearer difference."
        }
      ]
    },
    {
      "name": "Preprocessing",
      "items": [
        {
          "question": "Do I need to preprocess my image first?",
          "answer": "Not required, but it often improves results.  DoG-based filters are sensitive to noise, and cleaning that up before the DoG pass tends to give cleaner lines/tone than trying to fix it with Line thickness or Edge hardness alone."
        },
        {
          "question": "What's the difference between the preprocessing presets (light/standard/heavy/artistic/nature)?",
          "answer": "They differ in how much smoothing they apply and which filters they use. Light runs a single mild bilateral pass, good for already-clean studio shots or illustrations. Standard runs one moderately stronger bilateral pass for typical outdoor photos and portraits. Heavy and Nature both run two bilateral passes back to back for aggressive noise removal, but Nature uses a stronger first pass tuned for grass, foliage, and other fine natural texture, while Heavy is a bit more moderate and general-purpose. Artistic is the odd one out: it runs a Kuwahara filter (which gives a painterly, stylized look) followed by a light bilateral pass, rather than two bilateral passes."
        },
        {
          "question": "Can I preview what preprocessing alone does, before adding a DoG layer?",
          "answer": "Yes, when you change the preprocessing pipeline, the preview image will switch to the preprocessed image."
        }
      ]
    },
    {
      "name": "Layers and blending",
      "items": [
        {
          "question": "How do layers and blend modes work together?",
          "answer": "Layers let you run several DoG passes on the same image and combine them (the same idea as HDoG's own FDoG-AND-ADoG combination), just generalized so you aren't limited to one fixed recipe. Each layer can hold one or more DoG configs plus a blend mode describing how it merges with the layer below it."
        },
        {
          "question": "What's a good starting point for a lines + shading effect if I don't want to use HDoG directly?",
          "answer": "Stack an FDoG layer (for structure) over an ADoG layer (for tone) using a blend mode that keeps dark pixels from either layer.  This mirrors exactly what HDoG's logical AND is doing mathematically, just exposed as two separate, independently-tunable layers instead of one fixed combination."
        },
        {
          "question": "What's the difference between a \"DoG \" node and a \"layer\" node?",
          "answer": "A DoG node is a single XDoG/FDoG/ADoG/HDoG config, the smallest building block. A layer is a container that groups multiple nodes (configs or other layers) under a name and blend mode. Since layers can hold other layers, you can nest arbitrarily, for example a layer blending two sub-layers, each blending two configs."
        },
        {
          "question": "Why would I nest layers instead of just adding more configs to one layer?",
          "answer": "Blend mode applies per-layer so if you want to combine A and B one way, then blend that combined result with C a different way, you need A+B in their own layer, blended into C at the outer level. Flat lists can't express that; nesting can."
        }
      ]
    },
    {
      "name": "Performance",
      "items": [
        {
          "question": "Why is FDoG/HDoG so much slower than XDoG?",
          "answer": "FDoG needs an extra flow-field computation (the edge tangent flow) before it can even start filtering, which is the main added cost over XDoG. HDoG is the most expensive of the four because it runs a full FDoG pass and two ADoG passes (the second one just for shadow detail) and then combines them."
        },
        {
          "question": "Is this fast enough to preview in real time?",
          "answer": "The underlying algorithm is linear-time and GPU-parallelizable. Published benchmarks report 1000+ fps at HD resolution on a several-years-old mid-range GPU.  I am still learning WebGPU-optimization though, so it likely still needs improvements for that"
        }
      ]
    }
  ]

  examples: ProcessingExample[] = [
    {
      originalUrl: "assets/images/boat/original.webp",
      finalUrl: "assets/images/boat/xdog.webp",
    },
    {
      originalUrl: "assets/images/car/original.webp",
      finalUrl: "assets/images/car/xdog-hard.webp",
    },
    {
      originalUrl: "assets/images/dog/original.webp",
      finalUrl: "assets/images/dog/fdog.webp",
    },
    {
      originalUrl: "assets/images/garage/original.webp",
      finalUrl: "assets/images/garage/xdog.webp",
    },
    {
      originalUrl: "assets/images/house/original.webp",
      finalUrl: "assets/images/house/fdog.webp",
    },
    {
      originalUrl: "assets/images/marina/original.webp",
      finalUrl: "assets/images/marina/xdog.webp",
    },
    {
      originalUrl: "assets/images/spike/original.webp",
      finalUrl: "assets/images/spike/xdog.webp",
    },
    {
      originalUrl: "assets/images/yard/original.webp",
      finalUrl: "assets/images/yard/xdog.webp",
    },
  ];
}