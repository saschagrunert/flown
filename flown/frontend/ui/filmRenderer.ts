/**
 * A film of the story, picture by picture: flights in space over the
 * satellite ground, drawn with WebGL on a canvas of its own. The map could
 * play them (ui/replayAll.ts), but not in this format, not a set picture
 * at a time and not without what else the page draws on it.
 *
 * `draw` makes the picture at any second of the film and needs nothing of
 * the ones before it, so a slow phone makes the same film as a fast one,
 * only later (ui/filmRecorder.ts). How the camera goes and the light is
 * laid on is the shot's (calculations/filmShot.ts).
 */
import {
  ease,
  FILM_HEIGHT,
  FILM_WIDTH,
  filmCamera,
  type FilmCamera,
  type FilmShot,
} from "../calculations/filmShot";
import { FILM_POINT } from "../calculations/filmTracks";
import { globeLatitude, type FilmGlobe } from "./filmGlobe";
import type { FilmGround } from "./filmGround";
import {
  FILM_BLUR_FRAGMENT,
  FILM_CURTAINS,
  FILM_FINISH_FRAGMENT,
  FILM_GLOBE_FRAGMENT,
  FILM_GROUND_FRAGMENT,
  FILM_GROUND_VERTEX,
  FILM_HEADS,
  FILM_LIGHT_FRAGMENT,
  FILM_LINE_FRAGMENT,
  FILM_LINE_VERTEX,
  FILM_LINES,
  FILM_NIGHT,
  FILM_PICTURE_VERTEX,
  FILM_SHADOWS,
} from "./filmShaders";
import { HEATMAP_GRADIENT } from "./heatmapPaint";

const W = FILM_WIDTH;
const H = FILM_HEIGHT;

/** Draws words over the picture at the second `t` of the film */
export type FilmWords = (
  ctx: CanvasRenderingContext2D,
  t: number,
  camera: FilmCamera,
) => void;

/**
 * The words of the start or of the end: `counted` goes from 0 to 1 as
 * the figure of the end counts up
 */
export type FilmCard = (ctx: CanvasRenderingContext2D, counted: number) => void;

export interface FilmScene {
  shot: FilmShot;
  /** The flights as smoothTrack gives them, in the order of shot.starts */
  tracks: readonly Float32Array[];
  ground: FilmGround;
  /** The Earth it begins on, if it does */
  globe?: FilmGlobe;
  title?: FilmCard;
  card: FilmCard;
  /** The names on the picture, if it has any */
  names?: FilmWords;
}

export interface FilmRenderer {
  canvas: HTMLCanvasElement;
  /** How long the film is */
  seconds: number;
  /** Draw the picture at the second `t` of the film */
  draw: (t: number) => void;
  /** Give the memory of the graphics card back */
  destroy: () => void;
}

/** The numbers of a point as the line shader reads it: FILM_POINT and one */
const STRIDE = FILM_POINT + 1;
const FLOAT_BYTES = 4;

/**
 * The points of `tracks` one after the other for the line shader, which
 * reads four in a row for a stretch: the first and the last of each are
 * there twice, and the number after a point says how strongly the stretch
 * that begins there is drawn, which is not at all after the last
 */
export function filmPoints(
  tracks: readonly Float32Array[],
  { starts, reach }: Pick<FilmShot, "starts" | "reach">,
): Float32Array {
  const points = new Float32Array(
    tracks.reduce(
      (sum, { length }) => sum + (length / FILM_POINT + 2) * STRIDE,
      0,
    ),
  );
  let to = 0;
  tracks.forEach((track, index) => {
    const count = track.length / FILM_POINT;
    for (let k = -1; k <= count; k++) {
      const from = Math.min(count - 1, Math.max(0, k)) * FILM_POINT;
      points.set(track.subarray(from, from + FILM_POINT), to);
      points[to + 3] = (points[to + 3] ?? 0) + (starts[index] ?? 0);
      points[to + 5] =
        k >= 0 && k < count - 1
          ? 1 - ease(...reach, Math.hypot(points[to]!, points[to + 1]!))
          : 0;
      to += STRIDE;
    }
  });
  return points;
}

/** The colours of the heat as a row of pixels, the faint ones wide apart */
export function filmRamp(): Uint8Array {
  const stops = HEATMAP_GRADIENT.map(([density, rgb, alpha]) => [
    density,
    ...rgb.split(",").map(Number),
    alpha * 255,
  ]);
  const ramp = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const density = (i / 255) ** 1.7;
    let at = 1;
    while (at < stops.length - 1 && stops[at]![0]! < density) at++;
    const [from, to] = [stops[at - 1]!, stops[at]!];
    const part = Math.min(1, (density - from[0]!) / (to[0]! - from[0]!));
    for (let c = 0; c < 4; c++) {
      ramp[i * 4 + c] = from[c + 1]! + (to[c + 1]! - from[c + 1]!) * part;
    }
  }
  return ramp;
}

interface Program {
  program: WebGLProgram;
  /** Where a uniform is; null for one the compiler found no use for */
  at: (uniform: string) => WebGLUniformLocation | null;
}

/** A picture to draw into, and to read from in a later step */
interface Target {
  frame: WebGLFramebuffer | null;
  texture: WebGLTexture;
  width: number;
  height: number;
}

/**
 * Make the renderer of `scene`. Throws where the browser has no WebGL 2, or
 * none that adds up light beyond white, or a shader does not work in it.
 */
export function createFilmRenderer(scene: FilmScene): FilmRenderer {
  const { shot, ground } = scene;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    // The encoder and the page read it after it was drawn
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  if (!gl) throw new Error("No WebGL 2 for the film");
  const destroy = (): void =>
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  const words = document.createElement("canvas");
  words.width = W;
  words.height = H;
  const ctx = words.getContext("2d");
  if (
    !ctx ||
    !(
      gl.getExtension("EXT_color_buffer_float") ??
      gl.getExtension("EXT_color_buffer_half_float")
    )
  ) {
    destroy();
    throw new Error("No canvas for the film");
  }

  /** Let go of the context, and give up with what the driver said */
  const fail = (what: string, log: string | null): never => {
    destroy();
    throw new Error(`A shader of the film does not ${what}: ${log ?? ""}`);
  };
  /**
   * The attributes at the locations they are listed in. As GlLayer.compile
   * (ui/glLayer.ts) makes the map's, which it does not share: a module of
   * the feature bundle and of this one alone would be a chunk of its own.
   */
  const link = (
    vertex: string,
    fragment: string,
    attributes: readonly string[],
  ): Program => {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      // The link says no more than that a shader was not compiled
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        fail("compile", gl.getShaderInfoLog(shader));
      }
      gl.attachShader(program, shader);
      // It goes with the program it is attached to
      gl.deleteShader(shader);
    }
    attributes.forEach((name, at) => gl.bindAttribLocation(program, at, name));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      fail("link", gl.getProgramInfoLog(program));
    }
    const found = new Map<string, WebGLUniformLocation | null>();
    return {
      program,
      at(uniform) {
        let place = found.get(uniform);
        if (place === undefined) {
          place = gl.getUniformLocation(program, uniform);
          found.set(uniform, place);
        }
        return place;
      },
    };
  };
  const LINE_ATTRIBUTES = [
    "a_corner",
    "a_before",
    "a_from",
    "a_to",
    "a_after",
    "a_ground",
    "a_groundTo",
  ];
  const groundProgram = link(FILM_GROUND_VERTEX, FILM_GROUND_FRAGMENT, [
    "a_cell",
  ]);
  const lineProgram = link(
    FILM_LINE_VERTEX,
    FILM_LINE_FRAGMENT,
    LINE_ATTRIBUTES,
  );
  const [lightProgram, blurProgram, finishProgram] = [
    FILM_LIGHT_FRAGMENT,
    FILM_BLUR_FRAGMENT,
    FILM_FINISH_FRAGMENT,
  ].map((fragment) => link(FILM_PICTURE_VERTEX, fragment, ["a_corner"])) as [
    Program,
    Program,
    Program,
  ];

  const buffer = (data: BufferSource, target: GLenum = gl.ARRAY_BUFFER) => {
    gl.bindBuffer(target, gl.createBuffer());
    gl.bufferData(target, data, gl.STATIC_DRAW);
  };
  const attribute = (at: number, size: number, stride = 0, offset = 0) => {
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
  };
  const vertices = (fill: () => void): WebGLVertexArrayObject => {
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    fill();
    gl.bindVertexArray(null);
    return array;
  };

  const { cells, indices } = groundMesh(ground.size);
  const groundVertices = vertices(() => {
    buffer(cells);
    attribute(0, 2);
    buffer(indices, gl.ELEMENT_ARRAY_BUFFER);
  });
  const points = filmPoints(scene.tracks, shot);
  const stretches = Math.max(0, points.length / STRIDE - 3);
  const lineVertices = vertices(() => {
    buffer(new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]));
    attribute(0, 2);
    buffer(points as Float32Array<ArrayBuffer>);
    const stride = STRIDE * FLOAT_BYTES;
    for (const [at, size, offset] of [
      [1, 4, 0],
      [2, 4, stride],
      [3, 4, 2 * stride],
      [4, 4, 3 * stride],
      [5, 2, stride + 4 * FLOAT_BYTES],
      [6, 2, 2 * stride + 4 * FLOAT_BYTES],
    ] as const) {
      attribute(at, size, stride, offset);
      gl.vertexAttribDivisor(at, 1);
    }
  });
  const pictureVertices = vertices(() => {
    buffer(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
    attribute(0, 2);
  });

  const texture = (filter: GLenum): WebGLTexture => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, filter],
      [gl.TEXTURE_MAG_FILTER, filter],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    return made;
  };
  const heights = texture(gl.NEAREST);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R32F,
    ground.size,
    ground.size,
    0,
    gl.RED,
    gl.FLOAT,
    ground.heights,
  );
  /** A picture of the ground, seen from far and near and at a slant */
  const laid = (picture: HTMLCanvasElement): WebGLTexture => {
    const made = texture(gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      picture,
    );
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    // A phone has memory for a few canvases of this size
    picture.width = picture.height = 0;
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    // Which a browser without this blurs into the distance
    const slant = gl.getExtension("EXT_texture_filter_anisotropic");
    if (slant) {
      gl.texParameterf(gl.TEXTURE_2D, slant.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    }
    return made;
  };
  const imagery = laid(ground.picture);
  const map = laid(ground.map);
  const field = laid(ground.field);
  /** What the globe is drawn with: its pictures, from coarse to fine */
  const globe = scene.globe && {
    ...link(FILM_PICTURE_VERTEX, FILM_GLOBE_FRAGMENT, ["a_corner"]),
    lat: globeLatitude(scene.globe.lat),
    wide: scene.globe.world.box[2] - scene.globe.world.box[0],
    boxes: [
      scene.globe.world,
      ...scene.globe.between,
      { box: scene.globe.ground },
    ].map(({ box }) => box),
    textures: {
      u_square0: laid(scene.globe.world.picture),
      u_square1: laid(scene.globe.between[0].picture),
      u_square2: laid(scene.globe.between[1].picture),
      u_square3: imagery,
    },
  };
  if (globe) {
    // The world goes on beyond its edge, opposite the home base
    gl.bindTexture(gl.TEXTURE_2D, globe.textures.u_square0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  }
  const ramp = texture(gl.LINEAR);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    256,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    filmRamp(),
  );
  const wordsTexture = texture(gl.LINEAR);

  // The flights are hidden by the ground in front of them: one depth for
  // both
  const depth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, W, H);
  const target = (part: number, light: boolean, deep = false): Target => {
    const width = Math.floor(W / part);
    const height = Math.floor(H / part);
    const made = texture(gl.LINEAR);
    // Light adds up beyond white, which a byte does not hold
    gl.texStorage2D(
      gl.TEXTURE_2D,
      1,
      light ? gl.RGBA16F : gl.RGBA8,
      width,
      height,
    );
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      made,
      0,
    );
    if (deep) {
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl.DEPTH_ATTACHMENT,
        gl.RENDERBUFFER,
        depth,
      );
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      destroy();
      throw new Error("No light to draw the film with");
    }
    return { frame, texture: made, width, height };
  };
  const groundTarget = target(1, false, true);
  const flightsTarget = target(1, true, true);
  const lightTarget = target(1, true);
  // A narrow glow and a wide haze, each blurred across and then down
  const blurs = [4, 16].map(
    (part) => [target(part, true), target(part, true)] as const,
  );

  const into = (to: Target | null): void => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
    gl.viewport(0, 0, to?.width ?? W, to?.height ?? H);
  };
  const reads = (
    program: Program,
    textures: Record<string, WebGLTexture>,
  ): void => {
    Object.entries(textures).forEach(([uniform, from], unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, from);
      gl.uniform1i(program.at(uniform), unit);
    });
  };
  const picture = (): void => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  /** The words of this moment; how much of the start's or the end's shows */
  const write = (t: number, camera: FilmCamera): number => {
    const { title, card } = shot;
    const ending = t >= card[0];
    const shown = ending
      ? ease(card[0], card[1], t)
      : title && scene.title
        ? 1 - ease(...title, t)
        : 0;
    ctx.clearRect(0, 0, W, H);
    scene.names?.(ctx, t, camera);
    if (shown > 0) {
      ctx.globalAlpha = shown;
      if (ending) scene.card(ctx, 1 - (1 - ease(card[0], card[2], t)) ** 3);
      else scene.title?.(ctx, 1);
      ctx.globalAlpha = 1;
    }
    gl.bindTexture(gl.TEXTURE_2D, wordsTexture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, words);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    return shown;
  };

  /** What the shaders place the ground and the flights by at a second */
  const placed = (at: Program["at"], t: number): void => {
    gl.uniform1f(at("u_lift"), shot.lift);
    gl.uniform1f(at("u_base"), shot.base);
    gl.uniform1f(at("u_rise"), shot.rise(t));
    if (globe) {
      gl.uniform1f(at("u_bend"), shot.bend(t));
      gl.uniform3fv(at("u_lat"), globe.lat);
      gl.uniform1f(at("u_wide"), globe.wide);
    }
  };

  const drawGround = (camera: FilmCamera, t: number): void => {
    into(groundTarget);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clearColor(...FILM_NIGHT, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { program, at } = groundProgram;
    gl.useProgram(program);
    gl.uniformMatrix4fv(at("u_matrix"), false, camera.matrix);
    gl.uniform4fv(at("u_box"), ground.box);
    placed(at, t);
    gl.uniform1f(at("u_cells"), ground.size);
    gl.uniform1f(at("u_far"), camera.distance);
    gl.uniform1f(at("u_gain"), ground.gain);
    gl.uniform4fv(at("u_fieldBox"), ground.fieldBox);
    gl.uniform3fv(at("u_eye"), camera.eye);
    gl.uniform3fv(at("u_aim"), camera.at);
    gl.uniform3fv(at("u_night"), FILM_NIGHT);
    reads(groundProgram, {
      u_heights: heights,
      u_ground: imagery,
      u_map: map,
      u_field: field,
    });
    gl.bindVertexArray(groundVertices);
    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
  };

  /** The globe over the ground, as much as shows of it */
  const drawGlobe = (camera: FilmCamera, t: number): void => {
    const shown = shot.globe(t);
    if (!globe || shown <= 0) return;
    const { program, at } = globe;
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(program);
    gl.uniform3fv(at("u_eye"), camera.eye);
    for (const [index, name] of ["u_middle", "u_right", "u_up"].entries()) {
      gl.uniform3fv(at(name), camera.ray[index]!);
    }
    gl.uniform1f(at("u_base"), shot.base);
    gl.uniform3fv(at("u_lat"), globe.lat);
    gl.uniform1f(at("u_wide"), globe.wide);
    gl.uniform1f(at("u_gain"), ground.gain);
    gl.uniform1f(at("u_shown"), shown);
    gl.uniform1f(at("u_far"), camera.distance);
    gl.uniform3fv(at("u_night"), FILM_NIGHT);
    globe.boxes.forEach((box, index) =>
      gl.uniform4fv(at(`u_box${index}`), box),
    );
    reads(globe, globe.textures);
    gl.bindVertexArray(pictureVertices);
    picture();
    gl.disable(gl.BLEND);
    // The flights are hidden behind the ground
    gl.enable(gl.DEPTH_TEST);
  };

  const drawFlights = (camera: FilmCamera, t: number): void => {
    into(flightsTarget);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const { program, at } = lineProgram;
    gl.useProgram(program);
    gl.uniformMatrix4fv(at("u_matrix"), false, camera.matrix);
    gl.uniform2f(at("u_size"), W, H);
    gl.uniform1f(at("u_now"), shot.clock(t));
    placed(at, t);
    // Off the ground by a hair, which it would show through otherwise
    gl.uniform1f(at("u_above"), camera.distance * 0.0004);
    gl.uniform1f(at("u_fade"), shot.fade);
    gl.bindVertexArray(lineVertices);
    // Wider the nearer the camera is, within limits
    const near = Math.min(
      1.5,
      Math.max(0.8, (shot.near / camera.distance) ** 0.35),
    );
    const pass = (
      mode: number,
      width: number,
      heat: number,
      trail: number,
      head: number,
      shadow: number,
    ): void => {
      gl.uniform1i(at("u_mode"), mode);
      gl.uniform1f(at("u_width"), width);
      gl.uniform4f(at("u_light"), heat, trail, head, shadow);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, stretches);
    };
    pass(FILM_SHADOWS, 9 * near, 0, 0, 0, shot.shadow);
    pass(FILM_CURTAINS, 1, shot.curtain, 0, 0, 0);
    pass(FILM_LINES, shot.line * near, shot.heat, shot.trail, 0, 0);
    pass(FILM_HEADS, 34 * near, 0, 0, 1, 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
  };

  const drawLight = (): void => {
    gl.bindVertexArray(pictureVertices);
    into(lightTarget);
    gl.useProgram(lightProgram.program);
    reads(lightProgram, { u_flights: flightsTarget.texture, u_ramp: ramp });
    picture();
    gl.useProgram(blurProgram.program);
    const step = blurProgram.at("u_step");
    let from = lightTarget;
    for (const [down, across] of blurs) {
      for (let round = 0; round < 2; round++) {
        into(across);
        reads(blurProgram, { u_picture: from.texture });
        gl.uniform2f(step, 1 / down.width, 0);
        picture();
        into(down);
        reads(blurProgram, { u_picture: across.texture });
        gl.uniform2f(step, 0, 1 / down.height);
        picture();
        from = down;
      }
    }
  };

  return {
    canvas,
    seconds: shot.seconds,
    destroy,
    draw(t) {
      if (gl.isContextLost()) throw new Error("The film lost its canvas");
      const camera = filmCamera(shot.view(t), shot.fov);
      const shown = write(t, camera);
      drawGround(camera, t);
      drawGlobe(camera, t);
      drawFlights(camera, t);
      drawLight();
      into(null);
      gl.useProgram(finishProgram.program);
      reads(finishProgram, {
        u_ground: groundTarget.texture,
        u_light: lightTarget.texture,
        u_glow: blurs[0]![0].texture,
        u_haze: blurs[1]![0].texture,
        u_words: wordsTexture,
      });
      gl.uniform1f(finishProgram.at("u_card"), shown);
      gl.uniform1f(finishProgram.at("u_seed"), (t * 7.3) % 6);
      picture();
    },
  };
}

/** The ground as `size` by `size` points, and the triangles between them */
function groundMesh(size: number): {
  cells: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
} {
  const cells = new Float32Array(size * size * 2);
  const indices = new Uint32Array((size - 1) * (size - 1) * 6);
  let to = 0;
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const at = row * size + column;
      cells[at * 2] = column;
      cells[at * 2 + 1] = row;
      if (row === size - 1 || column === size - 1) continue;
      for (const corner of [at, at + 1, at + size]) indices[to++] = corner;
      for (const corner of [at + 1, at + size + 1, at + size]) {
        indices[to++] = corner;
      }
    }
  }
  return { cells, indices };
}
