/*!
 * PraeXR WebXR - experimental native immersive session.
 * Used by PraeHire (interview room) and PraChat (calm room).
 *
 * What this really is, in plain words:
 *  - The browser starts a real WebXR "immersive-vr" session. The headset then
 *    controls the view. Head tracking is real, with the position and the
 *    direction the headset reports. This is the part the split-screen mode
 *    cannot do.
 *  - The room is drawn with WebGL: a floor, four walls, a ceiling, a desk, a
 *    chair and a person made of simple shapes, and a text board. There are no
 *    photo textures and no 3D model files, so the download stays small.
 *  - The text board is a 2D canvas used as a texture. New text is drawn on it
 *    and shown on the board.
 *  - This file is EXPERIMENTAL. It has not been run on a headset. It only
 *    starts when the user presses a button and the browser says that an
 *    immersive-vr session is supported. If anything fails, the caller keeps
 *    the split-screen room, which always works.
 *  - No hand tracking, no pass-through AR and no room scanning are used here.
 */
(function (global) {
  "use strict";

  var api = {};
  var probeResult = { xr: false, vr: false, ar: false, checked: false };
  var probePromise = null;

  var session = null;
  var gl = null;
  var layer = null;
  var refSpace = null;
  var program = null;
  var roomBuffer = null;
  var boardBuffer = null;
  var boardTexture = null;
  var boardCanvas = null;
  var roomCount = 0;
  var boardCount = 0;
  var canvas = null;
  var running = false;
  var currentMode = "interview";
  var currentPreset = "boardroom";
  var lastText = "";

  /* ------------------------------------------------------------------ */
  /* Capability probe                                                   */
  /* ------------------------------------------------------------------ */

  function probe() {
    if (probePromise) return probePromise;
    probePromise = new Promise(function (resolve) {
      var xr = global.navigator && global.navigator.xr;
      probeResult.xr = !!xr;
      if (!xr || typeof xr.isSessionSupported !== "function") {
        probeResult.checked = true;
        resolve(probeResult);
        return;
      }
      var jobs = [
        xr.isSessionSupported("immersive-vr").then(function (ok) { probeResult.vr = !!ok; }).catch(function () {}),
        xr.isSessionSupported("immersive-ar").then(function (ok) { probeResult.ar = !!ok; }).catch(function () {})
      ];
      Promise.all(jobs).then(function () {
        probeResult.checked = true;
        resolve(probeResult);
      }).catch(function () {
        probeResult.checked = true;
        resolve(probeResult);
      });
    });
    return probePromise;
  }

  api.probe = probe;
  api.status = function () {
    return {
      xr: probeResult.xr,
      vr: probeResult.vr,
      ar: probeResult.ar,
      checked: probeResult.checked,
      running: running
    };
  };

  /* ------------------------------------------------------------------ */
  /* Matrix helpers (column major, like WebGL)                          */
  /* ------------------------------------------------------------------ */

  function mat4Multiply(out, a, b) {
    var a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    var a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    var a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    var a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    for (var i = 0; i < 4; i += 1) {
      var b0 = b[i * 4], b1 = b[i * 4 + 1], b2 = b[i * 4 + 2], b3 = b[i * 4 + 3];
      out[i * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[i * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[i * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[i * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Geometry builder                                                   */
  /* ------------------------------------------------------------------ */

  function hex(value) {
    var n = parseInt(String(value).replace("#", ""), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function shade(color, factor) {
    return [color[0] * factor, color[1] * factor, color[2] * factor];
  }

  function Builder() {
    this.data = [];
  }

  Builder.prototype.vertex = function (p, c, uv) {
    this.data.push(p[0], p[1], p[2], c[0], c[1], c[2], uv[0], uv[1]);
  };

  Builder.prototype.quad = function (a, b, c, d, color, uvA, uvB, uvC, uvD) {
    var uv = [
      uvA || [0, 0], uvB || [1, 0], uvC || [1, 1], uvD || [0, 1]
    ];
    this.vertex(a, color, uv[0]);
    this.vertex(b, color, uv[1]);
    this.vertex(c, color, uv[2]);
    this.vertex(a, color, uv[0]);
    this.vertex(c, color, uv[2]);
    this.vertex(d, color, uv[3]);
  };

  Builder.prototype.box = function (cx, cy, cz, w, h, d, hexColor) {
    var x0 = cx - w / 2, x1 = cx + w / 2;
    var y0 = cy - h / 2, y1 = cy + h / 2;
    var z0 = cz - d / 2, z1 = cz + d / 2;
    var base = hex(hexColor);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], shade(base, 0.92));
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], shade(base, 0.7));
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], shade(base, 0.84));
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], shade(base, 0.78));
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], shade(base, 1));
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], shade(base, 0.5));
  };

  Builder.prototype.count = function () {
    return this.data.length / 8;
  };

  function palette(mode) {
    if (mode === "calm") {
      return {
        floor: "#c8ab8b", ceiling: "#efe2d0", wall: "#e8d8c2", wallSide: "#dcc8ae",
        desk: "#b98d63", chair: "#8a6d52", body: "#6f8f7a", skin: "#d9b291",
        accent: "#f0dcbe", board: "#3c2d20", trimColor: "#efe2d0"
      };
    }
    if (currentPreset === "studio") {
      return {
        floor: "#3a3f47", ceiling: "#59606b", wall: "#6d7580", wallSide: "#5b626c",
        desk: "#2f3540", chair: "#20252d", body: "#33526f", skin: "#c99b78",
        accent: "#9fd0ff", board: "#0d1626", trimColor: "#0f172a"
      };
    }
    if (currentPreset === "office") {
      return {
        floor: "#2a231d", ceiling: "#1c1814", wall: "#3b2f26", wallSide: "#2f261f",
        desk: "#4a3527", chair: "#231a14", body: "#2c4a6d", skin: "#c99b78",
        accent: "#f0c48a", board: "#0a1220", trimColor: "#101826"
      };
    }
    return {
      floor: "#1b2432", ceiling: "#0b1018", wall: "#16233a", wallSide: "#111c2e",
      desk: "#24374f", chair: "#131f30", body: "#2b4f7d", skin: "#c99b78",
      accent: "#8fb6e8", board: "#0a1220", trimColor: "#0f172a"
    };
  }

  function buildRoom(mode) {
    var p = palette(mode);
    var b = new Builder();

    // Floor and ceiling.
    b.quad([-4, 0, -6], [4, 0, -6], [4, 0, 4], [-4, 0, 4], hex(p.floor));
    b.quad([-4, 3, 4], [4, 3, 4], [4, 3, -6], [-4, 3, -6], shade(hex(p.ceiling), 1));

    // Walls, seen from inside.
    b.quad([-4, 0, -6], [4, 0, -6], [4, 3, -6], [-4, 3, -6], hex(p.wall));
    b.quad([-4, 0, 4], [-4, 0, -6], [-4, 3, -6], [-4, 3, 4], hex(p.wallSide));
    b.quad([4, 0, -6], [4, 0, 4], [4, 3, 4], [4, 3, -6], shade(hex(p.wallSide), 0.94));

    if (mode === "calm") {
      // Window with a warm glow, a sofa, a small table.
      b.quad([-3.9, 0.9, -2.4], [-3.9, 0.9, 1.2], [-3.9, 2.3, 1.2], [-3.9, 2.3, -2.4], hex("#ffe4b8"));
      b.box(0, 0.42, -3.5, 2.8, 0.55, 0.9, p.desk);
      b.box(0, 0.95, -3.85, 2.8, 0.75, 0.3, "#d3ad88");
      b.box(-1.15, 0.42, -2.4, 0.35, 0.85, 0.9, p.chair);
      b.box(1.15, 0.42, -2.4, 0.35, 0.85, 0.9, p.chair);
      b.box(0.1, 0.5, 0.2, 1.2, 0.06, 0.7, p.desk);
      b.box(0.1, 0.25, 0.2, 0.1, 0.5, 0.1, "#8a6d52");
      // A tall plant in the corner.
      b.box(-3.3, 0.2, -4.8, 0.5, 0.4, 0.5, "#8a5a3b");
      b.box(-3.3, 1.05, -4.8, 1.1, 1.4, 0.5, "#5c8060");
      b.quad([-4, 0, -6], [4, 0, -6], [4, 1.2, -6], [-4, 1.2, -6], shade(hex(p.wall), 0.92));
    } else {
      // Desk, laptop, chair and the interviewer.
      b.box(0, 0.72, -2.4, 2.8, 0.07, 1.1, p.desk);
      b.box(0, 0.36, -2.0, 2.8, 0.72, 0.06, shade(hex(p.desk), 0.8));
      b.box(0, 0.82, -2.4, 0.62, 0.03, 0.42, "#0d1e33");
      b.box(0, 0.96, -2.62, 0.62, 0.26, 0.03, "#1b3552");
      b.box(0, 0.55, -3.6, 0.7, 1.1, 0.18, p.chair);
      b.box(0, 1.18, -3.55, 0.62, 0.78, 0.32, p.body);
      b.box(0, 1.62, -3.55, 0.26, 0.32, 0.26, p.skin);
      b.box(0, 1.79, -3.55, 0.28, 0.1, 0.28, "#1b2230");
      b.box(-1.55, 0.78, -2.4, 0.5, 0.1, 0.36, "#d9e2ec");
      b.box(1.5, 0.85, -2.5, 0.34, 0.34, 0.34, "#2f7a55");
      // A sign above the back wall.
      b.quad([-1.4, 2.35, -5.95], [1.4, 2.35, -5.95], [1.4, 2.85, -5.95], [-1.4, 2.85, -5.95], hex(p.accent));
      b.quad([-1.35, 2.4, -5.93], [1.35, 2.4, -5.93], [1.35, 2.8, -5.93], [-1.35, 2.8, -5.93], shade(hex(p.trimColor), 0.6));
    }

    return new Float32Array(b.data);
  }

  function drawBoardTexture() {
    if (!boardCanvas) return;
    var ctx = boardCanvas.getContext("2d");
    var w = boardCanvas.width;
    var h = boardCanvas.height;
    var calm = currentMode === "calm";
    ctx.fillStyle = calm ? "#3c2d20" : "#0a1220";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = calm ? "#c9a878" : "#3b82f6";
    ctx.lineWidth = 10;
    ctx.strokeRect(14, 14, w - 28, h - 28);
    ctx.fillStyle = calm ? "#f0dcbe" : "#93b4e8";
    ctx.font = "600 26px Arial, Helvetica, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText(calm ? "ONE SMALL THING" : "INTERVIEWER", 48, 44);

    var text = String(lastText || "").trim() || (calm
      ? "Take your time. Say one small thing you would like help with today."
      : "Tell me about the work you are most proud of.");
    var size = 46;
    var lines = [];
    for (;;) {
      ctx.font = "700 " + size + "px Arial, Helvetica, sans-serif";
      lines = wrapLines(ctx, text, w - 96);
      if (lines.length * (size * 1.32) <= h - 170 || size <= 26) break;
      size -= 2;
    }
    ctx.fillStyle = calm ? "#fff7ec" : "#f2f7ff";
    ctx.font = "700 " + size + "px Arial, Helvetica, sans-serif";
    var y = 108;
    var max = Math.floor((h - 170) / (size * 1.32));
    lines.slice(0, max).forEach(function (line) {
      ctx.fillText(line, 48, y);
      y += size * 1.32;
    });

    ctx.fillStyle = calm ? "#c9a878" : "#7d94b5";
    ctx.font = "500 22px Arial, Helvetica, sans-serif";
    ctx.fillText(calm ? "Take your time." : "Answer in your own words.", 48, h - 62);

    if (gl && boardTexture) {
      gl.bindTexture(gl.TEXTURE_2D, boardTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, boardCanvas);
    }
  }

  function wrapLines(ctx, text, maxWidth) {
    var words = String(text).split(/\s+/);
    var lines = [];
    var line = "";
    words.forEach(function (word) {
      var test = line ? line + " " + word : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    });
    if (line) lines.push(line);
    return lines;
  }

  function buildBoard() {
    var b = new Builder();
    var white = [1, 1, 1];
    // 1.6 m wide, 0.9 m high, at eye height, 2.75 m in front of the user.
    var halfW = 0.8;
    var halfH = 0.45;
    var y = 1.62;
    var z = -2.75;
    b.quad(
      [-halfW, y - halfH, z], [halfW, y - halfH, z], [halfW, y + halfH, z], [-halfW, y + halfH, z],
      white,
      [0, 1], [1, 1], [1, 0], [0, 0]
    );
    return new Float32Array(b.data);
  }

  /* ------------------------------------------------------------------ */
  /* WebGL                                                              */
  /* ------------------------------------------------------------------ */

  var VERT = [
    "attribute vec3 aPos; attribute vec3 aCol; attribute vec2 aUV;",
    "uniform mat4 uMVP; varying vec3 vCol; varying vec2 vUV;",
    "void main(){ gl_Position = uMVP * vec4(aPos, 1.0); vCol = aCol; vUV = aUV; }"
  ].join("\n");

  var FRAG = [
    "precision mediump float;",
    "uniform sampler2D uTex; uniform float uUseTex;",
    "varying vec3 vCol; varying vec2 vUV;",
    "void main(){ vec4 t = texture2D(uTex, vUV);",
    "gl_FragColor = vec4(mix(vCol, t.rgb, uUseTex), 1.0); }"
  ].join("\n");

  function compile(type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error("WebXR shader error");
    }
    return shader;
  }

  function setupGL() {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error("WebXR program link error");
    }
    gl.useProgram(program);

    roomBuffer = gl.createBuffer();
    boardBuffer = gl.createBuffer();

    boardCanvas = document.createElement("canvas");
    boardCanvas.width = 1024;
    boardCanvas.height = 576;

    boardTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, boardTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    uploadRoom();
    drawBoardTexture();
  }

  function uploadRoom() {
    var room = buildRoom(currentMode);
    gl.bindBuffer(gl.ARRAY_BUFFER, roomBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, room, gl.STATIC_DRAW);
    roomCount = room.length / 8;

    var board = buildBoard();
    gl.bindBuffer(gl.ARRAY_BUFFER, boardBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, board, gl.STATIC_DRAW);
    boardCount = board.length / 8;
  }

  function bindAttribs() {
    var stride = 8 * 4;
    var aPos = gl.getAttribLocation(program, "aPos");
    var aCol = gl.getAttribLocation(program, "aCol");
    var aUV = gl.getAttribLocation(program, "aUV");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aCol);
    gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(aUV);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, stride, 24);
  }

  var mvp = new Float32Array(16);
  var scratch = new Float32Array(16);

  function onFrame(time, frame) {
    if (!running || !session) return;
    session.requestAnimationFrame(onFrame);
    var pose = frame.getViewerPose(refSpace);
    if (!pose) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0.02, 0.03, 0.05, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(program);

    var uMVP = gl.getUniformLocation(program, "uMVP");
    var uUseTex = gl.getUniformLocation(program, "uUseTex");
    var uTex = gl.getUniformLocation(program, "uTex");
    gl.uniform1i(uTex, 0);

    for (var i = 0; i < pose.views.length; i += 1) {
      var view = pose.views[i];
      var viewport = layer.getViewport(view);
      if (!viewport) continue;
      gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
      mat4Multiply(mvp, view.projectionMatrix, view.transform.inverse.matrix);

      gl.uniformMatrix4fv(uMVP, false, mvp);

      gl.uniform1f(uUseTex, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, roomBuffer);
      bindAttribs();
      gl.drawArrays(gl.TRIANGLES, 0, roomCount);

      gl.uniform1f(uUseTex, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, boardTexture);
      gl.bindBuffer(gl.ARRAY_BUFFER, boardBuffer);
      bindAttribs();
      gl.drawArrays(gl.TRIANGLES, 0, boardCount);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                          */
  /* ------------------------------------------------------------------ */

  api.start = function (options) {
    var opts = options || {};
    currentMode = opts.mode === "calm" ? "calm" : "interview";
    currentPreset = opts.preset || "boardroom";
    lastText = opts.text || "";
    if (running) {
      drawBoardTexture();
      return Promise.resolve({ ok: true, message: "The WebXR room is already open." });
    }
    return probe().then(function (support) {
      if (!support.vr) {
        return {
          ok: false,
          message: "This device or browser cannot start a WebXR session. The split-screen room still works."
        };
      }
      if (typeof global.XRWebGLLayer === "undefined") {
        return { ok: false, message: "WebXR drawing is not available here. The split-screen room still works." };
      }
      canvas = document.createElement("canvas");
      canvas.className = "pxr-webxr-canvas";
      canvas.setAttribute("aria-hidden", "true");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
      document.body.appendChild(canvas);

      gl = canvas.getContext("webgl", { xrCompatible: true, antialias: true, alpha: false, depth: true });
      if (!gl) {
        cleanup();
        return { ok: false, message: "This browser has no WebGL. The split-screen room still works." };
      }

      var ready = gl.makeXRCompatible ? gl.makeXRCompatible() : Promise.resolve();

      return Promise.resolve(ready).then(function () {
        return global.navigator.xr.requestSession("immersive-vr", {
          optionalFeatures: ["local-floor", "bounded-floor"]
        });
      }).then(function (newSession) {
        session = newSession;
        layer = new global.XRWebGLLayer(session, gl);
        session.updateRenderState({ baseLayer: layer });
        var spaceJob = session.requestReferenceSpace("local-floor")["catch"](function () {
          return session.requestReferenceSpace("local");
        });
        return spaceJob;
      }).then(function (space) {
        refSpace = space;
        setupGL();
        running = true;
        session.addEventListener("end", function () {
          running = false;
          cleanup();
          if (typeof opts.onEnd === "function") {
            try { opts.onEnd(); } catch (error) {}
          }
        });
        session.requestAnimationFrame(onFrame);
        return { ok: true, message: "The WebXR room is open. Use the headset menu to leave." };
      });
    }).catch(function (error) {
      cleanup();
      return {
        ok: false,
        message: "The WebXR session could not start. The split-screen room still works."
      };
    });
  };

  api.stop = function () {
    if (session) {
      try { session.end(); } catch (error) {}
    }
    running = false;
    cleanup();
  };

  api.setText = function (text) {
    lastText = String(text || "");
    if (running) drawBoardTexture();
  };

  api.setPreset = function (preset) {
    currentPreset = preset || "boardroom";
    if (running && gl) uploadRoom();
  };

  function cleanup() {
    running = false;
    try {
      if (gl) {
        if (roomBuffer) gl.deleteBuffer(roomBuffer);
        if (boardBuffer) gl.deleteBuffer(boardBuffer);
        if (boardTexture) gl.deleteTexture(boardTexture);
      }
    } catch (error) {}
    roomBuffer = null;
    boardBuffer = null;
    boardTexture = null;
    program = null;
    gl = null;
    layer = null;
    refSpace = null;
    session = null;
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    canvas = null;
  }

  global.PraeXRWebXR = api;
})(window);
