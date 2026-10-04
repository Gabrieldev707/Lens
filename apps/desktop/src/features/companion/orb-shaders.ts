/**
 * Orb shaders (spec §31.1: procedural noise, audio-driven displacement). The sphere is
 * drawn per pixel on one quad: a smooth silhouette at any size, a soft halo around it,
 * and a single draw call. Colors arrive as raw sRGB and are written out as is.
 */

// Ashima Arts 3D simplex noise (MIT), the usual cheap procedural surface for this.
const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`

/** A full-canvas quad in clip space: the camera is irrelevant. */
export const ORB_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

export const ORB_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uPhase;
uniform float uLevel;
uniform float uEnergy;
uniform float uGlow;
uniform float uWobble;
uniform float uSwirl;
uniform float uWave;
uniform float uGrain;
uniform float uBreathe;
uniform float uDesaturate;
uniform float uFlatten;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
varying vec2 vUv;
${NOISE}
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  p.y *= 1.0 + uFlatten;
  float r = length(p);
  float ang = atan(p.y, p.x);
  // Idle breathing, voice pulse and a wobbling edge (the surface answering to sound).
  // Two slow, unsynchronized rhythms keep the breath organic without another noise pass.
  float breath = 1.0 + (sin(uTime * 1.15) * 0.78 + sin(uTime * 0.73 + 1.2) * 0.22) * uBreathe;
  float wob = snoise(vec3(cos(ang) * 1.3, sin(ang) * 1.3, uPhase * 0.6)) * uWobble;
  float R = 0.6 * breath * (1.0 + wob + uLevel * 0.05);
  float aa = fwidth(r) * 1.2;
  float inside = 1.0 - smoothstep(R - aa, R + aa, r);

  vec2 q = p / R;
  float q2 = min(dot(q, q), 1.0);
  float z = sqrt(1.0 - q2);
  vec3 n = vec3(q, z);
  float fres = pow(1.0 - z, 2.0);
  // Thinking swirls the flow around the vertical axis: internal orbital motion.
  float a = uPhase * (0.4 + 1.6 * uSwirl) + sin(uTime * 0.43) * 0.12;
  vec3 s = n;
  s.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * s.xz;
  float n1 = snoise(s * 1.6 + vec3(0.0, uPhase * 0.5, 0.0));
  float n2 = snoise(s * (3.2 + uGrain * 6.0) - vec3(uPhase * 0.7, 0.0, 0.0));
  // Listening: a waveform travelling across the sphere, stronger with the voice.
  float wave = sin(q.x * 9.0 - uTime * 6.0) * uWave * (0.35 + uLevel);

  // Aurora: bands of the state's colors flowing inside dark glass.
  float band = 0.5 + 0.5 * sin(n1 * 3.0 + q.y * 2.5 + wave * 2.0);
  vec3 inner = mix(uColA, uColB, band);
  inner = mix(inner, uColC, smoothstep(0.2, 0.9, n2 * 0.5 + 0.5) * (0.35 + 0.4 * uGrain));
  vec3 body = mix(vec3(0.02, 0.02, 0.03), inner * (0.3 + 0.7 * z), 0.35 + 0.6 * uEnergy);

  vec2 spot = vec2(cos(uTime * 2.2), sin(uTime * 2.2) * 0.35) * 0.55;
  body += uColC * exp(-dot(q - spot, q - spot) * 16.0) * uSwirl * 0.8;
  float livingGlow = uGlow * (1.0 + sin(uTime * 0.9 + 0.8) * uBreathe * 2.0);
  body += mix(uColA, uColB, 0.5 + 0.5 * sin(ang + uPhase)) * fres * (0.35 + 0.8 * livingGlow);
  vec3 light = normalize(vec3(-0.5, 0.6, 0.62));
  body += vec3(pow(max(dot(n, normalize(light + vec3(0.0, 0.0, 1.0))), 0.0), 60.0) * 0.35);
  body = mix(body, vec3(dot(body, vec3(0.299, 0.587, 0.114))), uDesaturate);

  // Premultiplied output: the halo fades into whatever is behind the canvas.
  float halo = exp(-max(r - R, 0.0) * 9.0) * livingGlow * 0.55 * (1.0 - inside);
  vec3 haloColor = mix(uColA, uColB, 0.5 + 0.5 * sin(ang + uPhase));
  gl_FragColor = vec4(body * inside + haloColor * halo, inside + halo);
}
`
