/**
 * The shaders of the films of the story (ui/filmRenderer.ts). A picture is
 * made in steps: the ground; the flights, which add up in a buffer of
 * their own (red the heat, green the trail behind each airplane, blue the
 * airplanes, alpha the shadows); their light, which takes its colours from
 * the heat ramp; that light blurred twice, for the glow; and all of it
 * together with the words on top.
 */

/** Kilometres from the middle of the Earth, and a turn around it */
const RADIUS = "6371.0";
const TURN = "6.2831853";

/**
 * Where a point of the plane is, `height` kilometres above the sea: as
 * lifted as the terrain has risen to, and on the ball of
 * FILM_GLOBE_FRAGMENT while that is still seen. u_lat is the sine and the
 * cosine of the latitude of the home base, and how far up the plane it is
 * (globeLatitude): a graphics chip's own sine is off by enough to put the
 * ground a tenth of the picture beside the marker in the far north.
 */
const PLACED = `
uniform float u_lift, u_base, u_rise, u_bend, u_wide;
uniform vec3 u_lat;
vec3 placed(vec2 at, float height) {
  float z = mix(u_base, height * u_lift, u_rise);
  vec3 level = vec3(at, z);
  if (u_bend <= 0.0) return level;
  vec2 turn = at / u_wide * ${TURN};
  float up = turn.y + u_lat.z;
  float ring = cos(turn.x) / cosh(up);
  vec3 way = vec3(
    sin(turn.x) / cosh(up),
    tanh(up) * u_lat.y - ring * u_lat.x,
    tanh(up) * u_lat.x + ring * u_lat.y);
  vec3 ball = way * (${RADIUS} + z - u_base) + vec3(0.0, 0.0, u_base - ${RADIUS});
  return mix(level, ball, u_bend);
}`;

/** Of the ground, as FILM_GROUND_FRAGMENT fogs it */
export const FILM_GROUND_VERTEX = `#version 300 es
in vec2 a_cell;
uniform mat4 u_matrix;
uniform highp sampler2D u_heights;
uniform vec4 u_box;
uniform float u_cells;
out vec2 v_uv;
out vec3 v_at;${PLACED}
void main() {
  v_uv = (a_cell + 0.5) / u_cells;
  v_at = placed(mix(u_box.xy, u_box.zw, v_uv), texelFetch(u_heights, ivec2(a_cell), 0).r);
  gl_Position = u_matrix * vec4(v_at, 1.0);
}`;

/** How much of the night there is as far away, in distances of the camera */
const FOG = `
float night(float away) { return 1.0 - exp(-pow(max(away - 0.75, 0.0) * 1.5, 1.6)); }`;

/** The night the ground fades into: far away, and at the edge of its tiles */
export const FILM_NIGHT = [0.027, 0.045, 0.075] as const;

export const FILM_GROUND_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec3 v_at;
uniform sampler2D u_ground;
uniform sampler2D u_map, u_field;
uniform vec4 u_fieldBox;
uniform vec3 u_eye, u_aim, u_night;
uniform float u_far, u_gain;
uniform vec4 u_box;
uniform float u_bend, u_wide;
out vec4 o_color;${FOG}
void main() {
  // On the ball there is one of each place: a ground wider than the world
  // would lie over itself there
  if (u_bend > 0.0 && abs(mix(u_box.x, u_box.z, v_uv.x)) > 0.5 * u_wide) discard;
  vec3 color = texture(u_ground, v_uv).rgb * u_gain * vec3(0.85, 1.0, 1.25);
  vec2 field = (v_at.xy - u_fieldBox.xy) / (u_fieldBox.zw - u_fieldBox.xy);
  vec2 inside = min(field, 1.0 - field);
  float near = smoothstep(0.0, 0.1, min(inside.x, inside.y));
  vec4 map = mix(texture(u_map, v_uv), texture(u_field, field), near);
  color = color * (1.0 - map.a) + map.rgb * vec3(0.7, 0.86, 1.1);
  float fog = night(distance(v_at, u_eye) / u_far);
  vec2 edge = min(v_uv, 1.0 - v_uv);
  fog = max(fog, 1.0 - smoothstep(0.0, 0.16, min(edge.x, edge.y)));
  float aside = distance(v_at.xy, u_aim.xy) / u_far;
  color *= mix(1.0, 0.45, smoothstep(0.2, 0.75, aside));
  o_color = vec4(mix(color, u_night, fog), 1.0);
}`;

/**
 * The Earth as a ball that touches the plane of the film at the home base,
 * and its air. What a pixel sees of it is looked up in the pictures of the
 * map, the finest that has it, by where that is on the plane.
 */
export const FILM_GLOBE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform vec3 u_eye, u_middle, u_right, u_up, u_night;
uniform vec3 u_lat;
uniform float u_base, u_wide, u_gain, u_shown, u_far;
uniform vec4 u_box0, u_box1, u_box2, u_box3;
uniform sampler2D u_square0, u_square1, u_square2, u_square3;
out vec4 o_color;
${FOG}
const float RADIUS = ${RADIUS};
const float TURN = ${TURN};
vec2 within(vec4 box, vec2 at) { return (at - box.xy) / (box.zw - box.xy); }
float inside(vec2 uv) {
  vec2 edge = min(uv, 1.0 - uv);
  return smoothstep(0.0, 0.14, min(edge.x, edge.y));
}
vec3 over(vec3 color, sampler2D square, vec4 box, vec2 at) {
  vec2 uv = within(box, at);
  return mix(color, texture(square, uv).rgb, inside(uv));
}
void main() {
  vec2 off = v_uv * 2.0 - 1.0;
  vec3 way = normalize(u_middle + u_right * off.x + u_up * off.y);
  // From the middle of the Earth, which is right under the home base
  vec3 eye = u_eye + vec3(0.0, 0.0, RADIUS - u_base);
  float ahead = -dot(eye, way);
  float past = length(eye + way * ahead);
  float ball = clamp((RADIUS - past) / max(fwidth(past), 1e-3) + 0.5, 0.0, 1.0) * step(0.0, ahead);
  vec3 up = normalize(eye + way * (ahead - sqrt(max(RADIUS * RADIUS - past * past, 0.0))));
  // To the east of the home base, and up its meridian to the pole
  float east = atan(up.x, up.z * u_lat.y - up.y * u_lat.x) / TURN;
  float pole = clamp(up.z * u_lat.x + up.y * u_lat.y, -0.9962, 0.9962);
  float north = (atanh(pole) - u_lat.z) / TURN;
  vec2 at = vec2(east, north) * u_wide;
  vec2 uv = within(u_box0, at);
  // Opposite the home base east becomes west, which is no step of the picture
  vec2 across = dFdx(uv), down = dFdy(uv);
  across.x -= round(across.x);
  down.x -= round(down.x);
  vec3 color = textureGrad(u_square0, uv, across, down).rgb;
  color = over(color, u_square1, u_box1, at);
  color = over(color, u_square2, u_box2, at);
  color = over(color, u_square3, u_box3, at) * u_gain * vec3(0.85, 1.0, 1.25);
  // Lit from the upper left, and blue where the air is seen through longest
  float away = smoothstep(1500.0, 9000.0, u_far);
  vec3 sun = normalize(-0.55 * normalize(u_right) + 0.6 * normalize(u_up) - 0.6 * normalize(u_middle));
  float day = smoothstep(-0.35, 0.75, dot(up, sun));
  color *= mix(1.0, 0.12 + 1.15 * day, away);
  float rim = pow(1.0 - clamp(-dot(up, way), 0.0, 1.0), 3.0);
  color += vec3(0.16, 0.5, 0.9) * rim * (0.25 + 0.6 * day);
  float high = max(past / RADIUS - 1.0, 0.0);
  vec3 air = vec3(0.13, 0.45, 0.85) * exp(-high * 22.0) * 0.62 * (0.3 + 0.7 * day);
  // Last where the ground fades into the night, or where there is none
  float far = (ahead - sqrt(max(RADIUS * RADIUS - past * past, 0.0))) / u_far;
  float held = max(night(far), 1.0 - inside(within(u_box3, at)));
  float shown = mix(u_shown, smoothstep(0.0, 0.6, u_shown), held);
  o_color = vec4(mix(u_night + air * step(0.0, ahead), color, ball), shown);
}`;

/** What FILM_LINE_VERTEX draws of each stretch of a flight, as u_mode */
export const FILM_LINES = 0;
export const FILM_SHADOWS = 1;
export const FILM_HEADS = 2;
export const FILM_CURTAINS = 3;

/**
 * A quad for the stretch from a_from to a_to (x, y, height and seconds),
 * with the points before and after it for the corners. a_ground has the
 * ground under a_from and how strongly the stretch is drawn: from the end
 * of a flight to the start of the next there is none.
 */
export const FILM_LINE_VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec4 a_before, a_from, a_to, a_after;
in vec2 a_ground, a_groundTo;
uniform mat4 u_matrix;
uniform vec2 u_size;
uniform float u_now, u_width, u_above;
uniform highp int u_mode;
out float v_side, v_time, v_strength;
out vec2 v_head;${PLACED}
vec2 pixel(vec4 at) { return at.xy / at.w * u_size * 0.5; }
vec4 place(vec4 at, float ground) {
  float height = u_mode == ${FILM_SHADOWS} ? ground : max(at.z, ground);
  return u_matrix * vec4(placed(at.xy, height) + vec3(0.0, 0.0, u_above), 1.0);
}
void main() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  v_side = v_time = 0.0;
  v_head = vec2(0.0);
  v_strength = a_ground.y;
  if (a_ground.y <= 0.0 || a_from.w > u_now) return;
  if (u_mode == ${FILM_HEADS} && a_to.w <= u_now) return;
  float part = a_to.w > a_from.w ? min((u_now - a_from.w) / (a_to.w - a_from.w), 1.0) : 1.0;
  vec4 end = mix(a_from, a_to, part);
  float ground = mix(a_ground.x, a_groundTo.x, part);
  vec4 from = place(a_from, a_ground.x);
  vec4 to = place(end, ground);
  if (from.w < u_above || to.w < u_above) return;
  vec2 p = pixel(from);
  vec2 q = pixel(to);
  v_time = mix(a_from.w, end.w, a_corner.x);
  if (u_mode == ${FILM_HEADS}) {
    v_head = vec2(a_corner.x * 2.0 - 1.0, a_corner.y);
    gl_Position = vec4((q + v_head * u_width) * 2.0 / u_size * to.w, to.z - 0.002 * to.w, to.w);
    return;
  }
  if (u_mode == ${FILM_CURTAINS}) {
    vec4 foot = a_corner.x < 0.5
      ? u_matrix * vec4(placed(a_from.xy, a_ground.x), 1.0)
      : u_matrix * vec4(placed(end.xy, ground), 1.0);
    gl_Position = a_corner.y > 0.0 ? (a_corner.x < 0.5 ? from : to) : foot;
    v_side = a_corner.y * 0.5 + 0.5;
    return;
  }
  vec2 way = q - p;
  float span = length(way);
  way = span > 1e-3 ? way / span : vec2(1.0, 0.0);
  vec2 other = a_corner.x < 0.5
    ? p - pixel(place(a_before, a_ground.x))
    : pixel(place(a_after, a_groundTo.x)) - q;
  float reach = length(other);
  vec2 along = way;
  float wide = u_width;
  if (reach > 0.05 && (a_corner.x < 0.5 || part >= 1.0)) {
    other /= reach;
    float ahead = dot(other, way);
    if (ahead > 0.2) along = normalize(way + other);
    // Inside a turn no wider than up to its middle: beyond it the stretches
    // would lie on each other, and their light would add up to a spark
    float left = (other.x * way.y - other.y * way.x) * (a_corner.x < 0.5 ? 1.0 : -1.0);
    if (left * a_corner.y > 0.0) {
      wide = min(wide, 0.5 * (span + reach) / max(acos(clamp(ahead, -1.0, 1.0)), 1e-3));
    }
  }
  vec2 aside = vec2(-along.y, along.x) / max(dot(along, way), 0.6);
  vec4 at = a_corner.x < 0.5 ? from : to;
  v_side = a_corner.y * wide / u_width;
  gl_Position = vec4(((a_corner.x < 0.5 ? p : q) + aside * a_corner.y * wide) * 2.0 / u_size * at.w, at.z - 0.001 * at.w, at.w);
}`;

/** u_light has the strength of the heat, the trail, the heads, the shadows */
export const FILM_LINE_FRAGMENT = `#version 300 es
precision highp float;
in float v_side, v_time, v_strength;
in vec2 v_head;
uniform float u_now, u_fade;
uniform highp int u_mode;
uniform vec4 u_light;
out vec4 o_light;
void main() {
  vec4 light = u_light * v_strength;
  if (u_mode == ${FILM_HEADS}) {
    float r = dot(v_head, v_head);
    if (r > 1.0) discard;
    o_light = vec4(0.0, 0.0, (exp(-r * 70.0) * 3.0 + exp(-r * 9.0) * 0.42) * (1.0 - r) * light.z, 0.0);
    return;
  }
  if (u_mode == ${FILM_CURTAINS}) {
    o_light = vec4(light.x * v_side * v_side, 0.0, 0.0, 0.0);
    return;
  }
  float glow = exp(-v_side * v_side * 6.0) - 0.0025;
  if (u_mode == ${FILM_SHADOWS}) {
    o_light = vec4(0.0, 0.0, 0.0, light.w * glow);
    return;
  }
  float fresh = exp(-(u_now - v_time) / u_fade);
  o_light = vec4(light.x * glow, light.y * glow * fresh, 0.0, 0.0);
}`;

/** The whole picture, for the steps after the flights */
export const FILM_PICTURE_VERTEX = `#version 300 es
in vec2 a_corner;
out vec2 v_uv;
void main() {
  v_uv = a_corner;
  gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);
}`;

export const FILM_LIGHT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_flights, u_ramp;
out vec4 o_color;
void main() {
  vec4 sum = texture(u_flights, v_uv);
  float heat = 1.0 - exp(-sum.r);
  vec4 ramp = texture(u_ramp, vec2(heat * 0.996 + 0.002, 0.5));
  vec3 color = ramp.rgb * ramp.a;
  color += vec3(0.42, 0.86, 1.0) * sum.g * 0.75;
  color += vec3(0.85, 0.97, 1.0) * sum.g * sum.g * 0.5;
  color += vec3(0.78, 0.94, 1.0) * sum.b;
  o_color = vec4(min(color, vec3(4.0)), clamp(sum.a, 0.0, 1.0));
}`;

export const FILM_BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_picture;
uniform vec2 u_step;
out vec4 o_color;
vec3 pair(float at) {
  return texture(u_picture, v_uv + u_step * at).rgb + texture(u_picture, v_uv - u_step * at).rgb;
}
void main() {
  vec3 color = texture(u_picture, v_uv).rgb * 0.1964;
  color += pair(1.41) * 0.2969 + pair(3.29) * 0.0945 + pair(5.18) * 0.0104;
  o_color = vec4(color, 1.0);
}`;

/** u_card is how much of the words of the start or the end shows */
export const FILM_FINISH_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_ground, u_light, u_glow, u_haze, u_words;
uniform float u_card, u_seed;
out vec4 o_color;
float noise(vec2 at) {
  return fract(sin(dot(at, vec2(12.9898, 78.233)) + u_seed) * 43758.5453);
}
void main() {
  vec4 light = texture(u_light, v_uv);
  vec3 color = texture(u_ground, v_uv).rgb * (1.0 - 0.62 * light.a);
  float behind = smoothstep(0.54, 0.68, v_uv.y) * u_card;
  color *= 1.0 - 0.86 * behind;
  vec3 glow = light.rgb + texture(u_glow, v_uv).rgb * 0.55 + texture(u_haze, v_uv).rgb * 0.75;
  glow *= 1.0 - 0.75 * behind;
  color += glow - color * min(glow, 1.0) * 0.6;
  color /= 1.0 + max(max(color.r, max(color.g, color.b)) - 1.0, 0.0) * 0.8;
  vec2 off = v_uv - 0.5;
  color *= 1.0 - dot(off, off) * 0.55;
  vec4 words = texture(u_words, vec2(v_uv.x, 1.0 - v_uv.y));
  color = mix(color, words.rgb / max(words.a, 1e-4), words.a);
  color += (noise(gl_FragCoord.xy) + noise(gl_FragCoord.xy + 7.0) - 1.0) * 1.3 / 255.0;
  o_color = vec4(color, 1.0);
}`;
