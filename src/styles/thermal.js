import { msg } from '../i18n/marker.js';
import { SENSOR_WARP_GLSL } from './sensorWarp.js';

/**
 * FLIR — Forward Looking Infrared
 * Military-grade thermal imaging with White-Hot/Black-Hot modes,
 * rising thermal haze, hot-spot bloom, temperature banding,
 * soft IR diffraction, and full HUD overlay rendered in GLSL.
 *
 * Exposed uniforms:
 *   sensitivity (0-1) — contrast/range of temperature mapping
 *   bloom (0-1)       — hot-spot bloom/bleed intensity
 *   mode (0-1)        — 0 = White-Hot, 1 = Black-Hot (step at 0.5)
 *   pixelation (1-6)  — sensor resolution pixelation grid size
 *   palette (0-1)     — 0 = monochrome FLIR, 1 = Ironbow "Predator" color ramp
 *
 * The round optics' aperture comes from `sensorWarp.js`, which the overlays
 * and the click pick follow; FLIR's lens draws without barrel distortion.
 */

/**
 * The hot-spot bloom is a 9x9 Gaussian over samples three texels apart. Its
 * weight is a row weight times a column weight and the stage reads its input
 * with nearest sampling, so this pass sums the nine samples of each row once
 * per texel and the main pass sums nine of those rows: 18 reads where one
 * pass took 81, with the same result. The row sum is written across two 8-bit
 * channels (whole 255ths in red, the remainder in green).
 */
const FLIR_BLOOM_ROWS_SHADER = /* glsl */ `
    uniform sampler2D colorTexture;
    uniform vec2 colorTextureDimensions;
    uniform float sensitivity;
    uniform float mode;
    in vec2 v_textureCoordinates;

    void main() {
      vec2 texel = 1.0 / colorTextureDimensions;
      float sens = mix(0.25, 1.0, sensitivity);
      float isBlackHot = step(0.5, mode);
      float rowSum = 0.0;
      float rowW = 0.0;
      for (int x = -4; x <= 4; x++) {
        vec2 offset = vec2(float(x), 0.0) * texel * 3.0;
        float sLuma = dot(texture(colorTexture, v_textureCoordinates + offset).rgb, vec3(0.299, 0.587, 0.114));
        float sMapped = clamp((sLuma - (0.5 - sens * 0.5)) / sens, 0.0, 1.0);
        float sFinal = mix(sMapped, 1.0 - sMapped, isBlackHot);
        float w = exp(-0.5 * float(x * x) / 8.0);
        rowSum += smoothstep(0.62, 1.0, sFinal) * w;
        rowW += w;
      }
      float scaled = rowSum / rowW * 255.0;
      out_FragColor = vec4(floor(scaled) / 255.0, fract(scaled), 0.0, 1.0);
    }
  `;

export const thermalShader = {
  name: 'thermal',
  // The drifting noise and the frame counter step at this rate, and an idle
  // scene is redrawn at it while the style draws.
  timeHz: 15,
  passes: [
    {
      name: 'bloomRows',
      texture: 'bloomRowsTexture',
      uniforms: ['sensitivity', 'mode'],
      fragmentShader: FLIR_BLOOM_ROWS_SHADER,
    },
  ],
  uniforms: {
    sensitivity: { default: 0.78, min: 0, max: 1, label: msg('Sensitivity') },
    bloom: { default: 0.18, min: 0, max: 1, label: msg('Bloom') },
    mode: { default: 0.33, min: 0, max: 1, label: msg('WHOT/BHOT') },
    pixelation: { default: 1.25, min: 1, max: 6, label: msg('Pixelation') },
    palette: { default: 0.0, min: 0, max: 1, label: msg('Ironbow') },
  },
  fragmentShader: /* glsl */ `
    uniform sampler2D colorTexture;
    uniform sampler2D bloomRowsTexture;
    uniform vec2 colorTextureDimensions;
    uniform float intensity;
    uniform float time;
    uniform float sensitivity;
    uniform float bloom;
    uniform float mode;
    uniform float pixelation;
    uniform float palette;
    in vec2 v_textureCoordinates;
${SENSOR_WARP_GLSL}
    // ── Ironbow "Predator" thermal palette ────────────────
    // Maps a 0-1 temperature to the classic FLIR ironbow ramp:
    // black -> deep purple -> magenta -> red -> orange -> yellow -> white.
    vec3 ironbow(float t) {
      t = clamp(t, 0.0, 1.0);
      const vec3 c0 = vec3(0.0, 0.0, 0.0);     // cold
      const vec3 c1 = vec3(0.13, 0.0, 0.30);   // deep purple
      const vec3 c2 = vec3(0.49, 0.0, 0.45);   // magenta
      const vec3 c3 = vec3(0.86, 0.10, 0.18);  // red
      const vec3 c4 = vec3(1.0, 0.55, 0.0);    // orange
      const vec3 c5 = vec3(1.0, 0.91, 0.32);   // yellow
      const vec3 c6 = vec3(1.0, 1.0, 1.0);     // hot (white)
      float s = t * 6.0;
      if (s < 1.0) return mix(c0, c1, s);
      if (s < 2.0) return mix(c1, c2, s - 1.0);
      if (s < 3.0) return mix(c2, c3, s - 2.0);
      if (s < 4.0) return mix(c3, c4, s - 3.0);
      if (s < 5.0) return mix(c4, c5, s - 4.0);
      return mix(c5, c6, s - 5.0);
    }

    // ── Value noise (coherent, smooth, drifting) ──────────
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    float valueNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f); // smoothstep interpolation
      float a = hash(i);
      float b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0));
      float d = hash(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    // Fractal Brownian motion for layered coherent noise
    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      vec2 shift = vec2(100.0);
      for (int i = 0; i < 4; i++) {
        v += a * valueNoise(p);
        p = p * 2.0 + shift;
        a *= 0.5;
      }
      return v;
    }

    // ── Crosshair ─────────────────────────────────────────
    float crosshair(vec2 uv) {
      vec2 c = uv - 0.5;
      float h = smoothstep(0.0015, 0.0005, abs(c.y)) *
                step(0.015, abs(c.x)) * step(abs(c.x), 0.04);
      float v = smoothstep(0.0015, 0.0005, abs(c.x)) *
                step(0.015, abs(c.y)) * step(abs(c.y), 0.04);
      return clamp(h + v, 0.0, 1.0);
    }

    // ── Scale bar (right edge) ────────────────────────────
    float scaleBar(vec2 uv) {
      // Vertical bar on right edge
      float barX = step(0.94, uv.x) * step(uv.x, 0.955);
      float barY = step(0.15, uv.y) * step(uv.y, 0.85);
      return barX * barY;
    }

    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 dims = colorTextureDimensions;
      vec2 texel = 1.0 / dims;
      vec2 hudUV = uv; // preserve original UV for HUD overlay

      // ── Circular optics field of view (sensorWarp.js aperture) ──
      float radius = sensorApertureRadius(uv, dims);
      float lensMask = sensorTubeMask(radius);
      // Brightness falloff (center brightest)
      float lensShading = max(1.0 - radius * radius * 0.14, 0.0);

      // Outside the optics the picture fades to black with the style.
      if (lensMask <= 0.0) {
        out_FragColor = vec4(texture(colorTexture, uv).rgb * (1.0 - intensity), 1.0);
        return;
      }

      // ── Sensor resolution pixelation (authentic FLIR resolution limits) ──
      float pixSize = mix(1.0, pixelation, intensity);
      vec2 snappedUV = floor(uv * dims / pixSize) * pixSize / dims;
      uv = mix(uv, snappedUV, intensity);

      // ── Soft IR blur (thermal cameras have lower resolution / diffraction) ──
      vec3 blurred = vec3(0.0);
      float totalWeight = 0.0;
      for (int y = -2; y <= 2; y++) {
        for (int x = -2; x <= 2; x++) {
          float w = exp(-0.5 * float(x * x + y * y) / 2.0);
          blurred += texture(colorTexture, uv + vec2(float(x), float(y)) * texel * 1.5).rgb * w;
          totalWeight += w;
        }
      }
      blurred /= totalWeight;
      vec4 original = texture(colorTexture, uv);

      // Mix between sharp and blurred based on intensity (kept crisp enough for street structure)
      vec3 src = mix(original.rgb, blurred, 0.32 * intensity);

      // ── Luminance → temperature mapping ─────────────────
      float luma = dot(src, vec3(0.299, 0.587, 0.114));

      // Sensitivity remaps the luminance range
      float sens = mix(0.25, 1.0, sensitivity);
      float temp = clamp((luma - (0.5 - sens * 0.5)) / sens, 0.0, 1.0);

      // ── Temperature banding (contour lines) ─────────────
      float bands = 12.0;
      float bandLine = abs(fract(temp * bands) - 0.5);
      float contour = smoothstep(0.04, 0.06, bandLine);
      temp *= mix(1.0, contour * 0.85 + 0.15, 0.3 * intensity);

      // Slowly rising thermal haze affects the same temperature field in all palettes.
      vec2 hp = vec2((uv.x - 0.5) * dims.x / dims.y, uv.y - 0.5) * 1.6;
      hp += vec2(0.018, -0.05) * time;
      hp += 0.6 * (fbm(hp * 0.7 + vec2(0.0, time * 0.03)) - 0.47);
      float haze = fbm(hp) - 0.47;
      float hotGuard = 1.0 - smoothstep(0.60, 0.88, temp);
      temp = clamp(temp + haze * 0.18 * hotGuard * intensity, 0.0, 1.0);

      // ── White-Hot / Black-Hot mode ──────────────────────
      float isBlackHot = step(0.5, mode);
      float thermal = mix(temp, 1.0 - temp, isBlackHot);

      // Monochrome FLIR (white/black-hot) vs Ironbow "Predator" color ramp.
      // Ironbow maps simulated image intensity (cold->dark, hot->white) so the colors
      // read correctly regardless of the WHOT/BHOT toggle.
      vec3 mono = vec3(thermal);
      vec3 iron = ironbow(temp);
      vec3 thermalColor = mix(mono, iron, palette);

      // ── Hot-spot bloom/bleed: the rows pass summed each row, the columns
      //    sum here ──
      float bloomSample = 0.0;
      float bloomWeight = 0.0;
      for (int y = -4; y <= 4; y++) {
        vec2 rows = texture(bloomRowsTexture, uv + vec2(0.0, float(y)) * texel * 3.0).rg;
        float w = exp(-0.5 * float(y * y) / 8.0);
        bloomSample += (rows.r + rows.g / 255.0) * w;
        bloomWeight += w;
      }
      bloomSample /= bloomWeight;
      thermalColor += bloomSample * bloom * 0.55 * (1.0 - 0.5 * thermalColor);

      // Fixed-pattern sensor grain, re-rolled each clock step.
      float frameStep = mod(floor(time * 15.0), 251.0);
      thermalColor += (hash(floor(gl_FragCoord.xy) + frameStep * vec2(29.0, 61.0)) - 0.5) * 0.035 * intensity;

      // ── HUD Overlay ─────────────────────────────────────
      float hud = 0.0;

      // Center crosshair
      hud += crosshair(hudUV) * 0.7;

      // Scale bar (right edge gradient)
      float bar = scaleBar(hudUV);
      if (bar > 0.0) {
        float barGrad = (hudUV.y - 0.15) / 0.7; // 0 at bottom, 1 at top
        float barVal = mix(barGrad, 1.0 - barGrad, isBlackHot);
        thermalColor = mix(thermalColor, vec3(barVal), bar * 0.9);
      }

      // Composite HUD (rendered in white, slightly transparent)
      // Actually, HUD should always be visible — use contrast
      thermalColor += hud * 0.6 * intensity;

      // ── Lens shading + vignette ───────────────────
      thermalColor *= lensShading;
      thermalColor *= lensMask;

      // Clamp final
      thermalColor = clamp(thermalColor, 0.0, 1.0);

      out_FragColor = vec4(mix(original.rgb, thermalColor, intensity), 1.0);
    }
  `,
};
