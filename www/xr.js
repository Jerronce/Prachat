/*!
 * PraeXR - phone headset ("cardboard") immersive room viewer.
 * Used by PraeHire (interview room) and PraChat (calm room).
 *
 * What this really is, in plain words:
 *  - The room is drawn in CSS 3D. Two copies sit side by side, one for each eye,
 *    so a phone inside a cardboard or phone headset shows one wide view.
 *  - Head direction comes from the phone gyroscope (DeviceOrientation).
 *    When there is no gyroscope, you drag with a finger or use arrow keys.
 *  - No native VR / AR / WebXR session is used. This is a stereo screen mode.
 *    Native WebXR support is detected and reported, never claimed.
 *  - Speech goes through the browser speech service. Voice input uses the
 *    browser speech recognition, which some app containers do not provide.
 *  - There is always a pause screen, a single-view (2D) mode and an exit.
 */
(function (global) {
  "use strict";

  var DEG = Math.PI / 180;

  var root = null;
  var cfg = null;
  var el = {};
  var api = {};

  var gyro = { base: false, yaw: 0, pitch: 0, offsetYaw: 0, offsetPitch: 0, bound: false, events: 0 };
  var drag = { down: false, moved: 0, x: 0, y: 0, yaw: 0, pitch: 0 };
  var muted = false;
  var currentScene = "boardroom";
  var xrProbe = null;
  var recognition = null;
  var listening = false;
  var busy = false;
  var savedOverflow = "";
  var countdownTimer = 0;
  var historyPushed = false;
  var popHandler = null;

  /* ------------------------------------------------------------------ */
  /* Capability detection                                               */
  /* ------------------------------------------------------------------ */

  function capabilities() {
    var caps = {
      stereo: true,
      gyro: typeof global.DeviceOrientationEvent !== "undefined",
      gyroNeedsPermission: !!(global.DeviceOrientationEvent && typeof global.DeviceOrientationEvent.requestPermission === "function"),
      speechOut: !!(global.speechSynthesis && global.SpeechSynthesisUtterance),
      speechIn: !!(global.SpeechRecognition || global.webkitSpeechRecognition),
      fullscreen: !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen),
      webxr: !!global.navigator.xr,
      webxrImmersive: false,
      webxrAr: false,
      gamepad: !!(global.navigator && typeof global.navigator.getGamepads === "function"),
      secure: !!global.isSecureContext,
      webgl: false
    };
    try {
      var canvas = document.createElement("canvas");
      caps.webgl = !!(canvas.getContext("webgl") || canvas.getContext("experimental-webgl"));
    } catch (error) {
      caps.webgl = false;
    }
    if (global.navigator.xr && typeof global.navigator.xr.isSessionSupported === "function") {
      global.navigator.xr.isSessionSupported("immersive-vr").then(function (ok) {
        caps.webxrImmersive = !!ok;
      }).catch(function () {});
    }
    return caps;
  }

  function capabilityLine() {
    var caps = capabilities();
    var parts = [];
    parts.push(caps.gyro ? "Gyroscope look is available." : "No gyroscope here. You can drag to look around.");
    parts.push("This is a split-screen headset mode, not a native VR session.");
    if (caps.gamepad) parts.push("A game pad or a remote that pairs as a pad is read while the room is open.");
    if (!caps.speechIn) parts.push("Voice input is not available here. Use the buttons or type in the app.");
    return parts.join(" ");
  }

  /* A full report for the page: WebXR, gyroscope, game pad and speech.
     The WebXR part is asynchronous, so the caller gets a Promise. */
  function detect() {
    if (xrProbe) return xrProbe;
    var caps = capabilities();
    var report = {
      gyro: caps.gyro,
      gamepad: caps.gamepad,
      speechIn: caps.speechIn,
      speechOut: caps.speechOut,
      webgl: caps.webgl,
      webxr: caps.webxr,
      immersiveVr: false,
      immersiveAr: false,
      nativeSession: false
    };
    var jobs = [];
    if (global.navigator && global.navigator.xr && typeof global.navigator.xr.isSessionSupported === "function") {
      jobs.push(global.navigator.xr.isSessionSupported("immersive-vr").then(function (ok) {
        report.immersiveVr = !!ok;
      }).catch(function () {}));
      jobs.push(global.navigator.xr.isSessionSupported("immersive-ar").then(function (ok) {
        report.immersiveAr = !!ok;
      }).catch(function () {}));
    }
    xrProbe = Promise.all(jobs).then(function () {
      report.nativeSession = !!(report.immersiveVr && global.XRWebGLLayer);
      return report;
    }).catch(function () {
      return report;
    });
    return xrProbe;
  }

  /* Room presets. Each preset is the same room with a different look and
     a few extra props, so the download stays small. */
  var PRESETS = {
    interview: [
      { id: "boardroom", label: "Boardroom" },
      { id: "studio", label: "Video studio" },
      { id: "office", label: "Office" }
    ],
    calm: [
      { id: "lounge", label: "Quiet lounge" },
      { id: "garden", label: "Garden window" }
    ]
  };

  function presetsFor(mode) {
    return (mode === "calm" ? PRESETS.calm : PRESETS.interview).slice();
  }

  function defaultScene(mode) {
    return mode === "calm" ? "lounge" : "boardroom";
  }

  /* ------------------------------------------------------------------ */
  /* Orientation math (quaternion from DeviceOrientation, three.js order) */
  /* ------------------------------------------------------------------ */

  function quatFromYXZ(x, y, z) {
    var c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
    var s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
    return [
      s1 * c2 * c3 + c1 * s2 * s3,
      c1 * s2 * c3 - s1 * c2 * s3,
      c1 * c2 * s3 - s1 * s2 * c3,
      c1 * c2 * c3 + s1 * s2 * s3
    ];
  }

  function quatMultiply(a, b) {
    return [
      a[0] * b[3] + a[3] * b[0] + a[1] * b[2] - a[2] * b[1],
      a[1] * b[3] + a[3] * b[1] + a[2] * b[0] - a[0] * b[2],
      a[2] * b[3] + a[3] * b[2] + a[0] * b[1] - a[1] * b[0],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ];
  }

  function rotateByQuat(q, v) {
    var x = q[0], y = q[1], z = q[2], w = q[3];
    var tx = 2 * (y * v[2] - z * v[1]);
    var ty = 2 * (z * v[0] - x * v[2]);
    var tz = 2 * (x * v[1] - y * v[0]);
    return [
      v[0] + w * tx + (y * tz - z * ty),
      v[1] + w * ty + (z * tx - x * tz),
      v[2] + w * tz + (x * ty - y * tx)
    ];
  }

  function orientationToLook(betaDeg, gammaDeg, alphaDeg) {
    var beta = betaDeg * DEG;
    var gamma = gammaDeg * DEG;
    var alpha = alphaDeg * DEG;
    var q = quatFromYXZ(beta, alpha, -gamma);
    // Turn the device frame into a camera frame (camera looks down its own -Z).
    var tilt = quatFromYXZ(-Math.PI / 2, 0, 0);
    q = quatMultiply(q, tilt);
    var fwd = rotateByQuat(q, [0, 0, -1]);
    var yaw = Math.atan2(fwd[0], -fwd[2]) / DEG;
    var pitch = Math.asin(Math.max(-1, Math.min(1, fwd[1]))) / DEG;
    var screenAngle = 0;
    try {
      screenAngle = (global.screen && global.screen.orientation && global.screen.orientation.angle) || global.orientation || 0;
    } catch (error) {
      screenAngle = 0;
    }
    yaw -= screenAngle;
    return { yaw: yaw, pitch: pitch };
  }

  /* ------------------------------------------------------------------ */
  /* Speech                                                             */
  /* ------------------------------------------------------------------ */

  function speechText(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[*_#>`|]/g, " ")
      .replace(/\[(.*?)\]\([^)]*\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function say(text) {
    var clean = speechText(text);
    if (muted) return false;
    if (!clean || !capabilities().speechOut) return false;
    try {
      global.speechSynthesis.cancel();
      var utterance = new global.SpeechSynthesisUtterance(clean.slice(0, 1200));
      utterance.rate = 0.95;
      utterance.pitch = 1;
      global.speechSynthesis.speak(utterance);
      return true;
    } catch (error) {
      return false;
    }
  }

  function stopSpeech() {
    try {
      if (global.speechSynthesis) global.speechSynthesis.cancel();
    } catch (error) {}
  }

  function getRecognizer() {
    var Ctor = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!Ctor) return null;
    if (recognition) return recognition;
    recognition = new Ctor();
    recognition.lang = (global.navigator.language || "en-US");
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;
    recognition.onstart = function () {
      listening = true;
      setStatus("Listening. Speak your answer, then stop.");
      setListening(true);
    };
    recognition.onend = function () {
      listening = false;
      setListening(false);
      if (!busy) setStatus("Tap the screen for controls, or answer by voice again.");
    };
    recognition.onerror = function (event) {
      listening = false;
      setListening(false);
      var reason = event && event.error === "not-allowed"
        ? "Microphone permission was blocked. Allow the microphone, or use the app's text box."
        : "Voice input did not work here. Use the app's text box instead.";
      setStatus(reason);
      toast(reason);
    };
    recognition.onresult = function (event) {
      var text = "";
      try {
        text = event.results[0][0].transcript || "";
      } catch (error) {
        text = "";
      }
      if (text) handleVoice(text);
    };
    return recognition;
  }

  /* The button path for voice. A headset remote cannot type, so the pause
     menu also has a small text box for anyone who can reach the screen. */
  function sendPrompt() {
    var box = el.prompt;
    if (!box) return;
    var text = String(box.value || "").trim();
    if (!text) {
      toast("Write a short sentence first.");
      if (box.focus) box.focus();
      return;
    }
    box.value = "";
    handleVoice(text);
  }

  function handleVoice(text) {
    if (busy || !cfg) return;
    busy = true;
    setBoard("You said: " + text);
    setStatus("Thinking...");
    Promise.resolve()
      .then(function () { return cfg.onVoice ? cfg.onVoice(text) : ""; })
      .then(function (reply) {
        busy = false;
        if (!root) return;
        if (reply) {
          setBoard(reply);
          say(reply);
          setStatus("Reply ready. Tap the screen for controls.");
        } else {
          setStatus("No reply came back. You can try again or use the app's text box.");
        }
      })
      .catch(function () {
        busy = false;
        if (!root) return;
        var message = "The coach could not reply just now. Your practice room still works. Try again, or use the text box in the app.";
        setBoard(message);
        say(message);
        setStatus(message);
      });
  }

  function askVoice() {
    var rec = getRecognizer();
    if (!rec) {
      var message = "Voice input is not available in this app. Use the app's voice button or type instead.";
      setStatus(message);
      toast(message);
      return false;
    }
    if (listening) {
      try { rec.stop(); } catch (error) {}
      return false;
    }
    stopSpeech();
    try {
      rec.start();
      return true;
    } catch (error) {
      setStatus("Voice input could not start. Try again, or type instead.");
      return false;
    }
  }

  function setListening(on) {
    if (el.listenDot) el.listenDot.classList.toggle("is-on", !!on);
  }

  /* ------------------------------------------------------------------ */
  /* Markup                                                             */
  /* ------------------------------------------------------------------ */

  function face(cls, style, inner) {
    return '<div class="pxr-face ' + cls + '" style="' + style + '">' + (inner || "") + "</div>";
  }

  function interviewScene() {
    var back = [
      face("pxr-sign", "left:calc(50% - 260px);top:10px;width:520px;height:110px;", "<span>PRAEHIRE</span><small>Practice interview room</small>"),
      face("pxr-strip", "left:0;top:270px;width:100%;height:14px;", ""),
      face("pxr-panel", "left:120px;top:340px;width:260px;height:180px;", ""),
      face("pxr-panel", "right:120px;top:340px;width:260px;height:180px;", ""),
      '<div class="pxr-prop pxr-prop--studio pxr-onair" aria-hidden="true">ON AIR</div>'
    ].join("");
    var left = [
      face("pxr-window", "left:60px;top:150px;width:640px;height:520px;", "<span class=\"pxr-window-glass\"></span><span class=\"pxr-window-frame\"></span>")
    ].join("");
    var right = [
      face("pxr-poster", "right:90px;top:170px;width:520px;height:420px;", "<strong>PREPARE.<br>PRACTISE.<br>PROGRESS.</strong>"),
      '<div class="pxr-prop pxr-prop--office pxr-bookcase" aria-hidden="true"><span></span><span></span><span></span><span></span></div>'
    ].join("");
    var deskTop = face("pxr-desk-top", "left:-560px;top:-170px;width:1120px;height:340px;transform:translateZ(-980px) translateY(430px) rotateX(90deg);", "");
    var deskFront = face("pxr-desk-front", "left:-560px;top:-95px;width:1120px;height:190px;transform:translateZ(-812px) translateY(470px);", "<span class=\"pxr-desk-badge\">PraeHire</span>");
    var laptop = face("pxr-laptop", "left:-160px;top:-105px;width:320px;height:210px;transform:translateZ(-900px) translateY(300px) rotateX(-16deg);", "");
    var interviewer = face("pxr-person", "left:-260px;top:-330px;width:520px;height:660px;transform:translateZ(-1150px) translateY(20px);", [
      '<span class="pxr-chair"></span>',
      '<span class="pxr-body"></span>',
      '<span class="pxr-arm pxr-arm--l"></span>',
      '<span class="pxr-arm pxr-arm--r"></span>',
      '<span class="pxr-neck"></span>',
      '<span class="pxr-head"><span class="pxr-eye-dot" style="left:38px"></span><span class="pxr-eye-dot" style="right:38px"></span><span class="pxr-mouth"></span></span>',
      '<span class="pxr-hair"></span>',
      '<span class="pxr-badge">IH</span>'
    ].join(""));
    var plant = face("pxr-plant", "left:-1000px;top:-260px;width:260px;height:420px;transform:translateZ(-900px) translateY(250px);", '<span class="pxr-pot"></span>');
    var board = face("pxr-board", "left:-190px;top:-115px;width:380px;height:230px;transform:translateZ(-900px) translateY(-330px);",
      '<div class="pxr-board-head"><span>INTERVIEWER</span><span class="pxr-board-dot" aria-hidden="true"></span></div>' +
      '<p class="pxr-board-text pxr-board-text--md"></p>' +
      '<div class="pxr-board-foot">Pause: tap the screen or press Back</div>');
    var softbox = face("pxr-prop pxr-prop--studio pxr-softbox", "left:-1180px;top:-420px;width:250px;height:560px;transform:translateZ(-1000px) translateY(120px) rotateY(26deg);", "<span></span>");
    var tripod = face("pxr-prop pxr-prop--studio pxr-tripod", "left:1060px;top:-180px;width:220px;height:430px;transform:translateZ(-950px) translateY(300px);", "<span></span><span></span><span></span>");
    var room = [
      face("pxr-wall pxr-wall--back", "left:-1400px;top:-800px;width:2800px;height:1600px;transform:translateZ(-1800px);", back),
      face("pxr-wall pxr-wall--left", "left:-900px;top:-800px;width:1800px;height:1600px;transform:translateX(-1400px) rotateY(90deg);", left),
      face("pxr-wall pxr-wall--right", "left:-900px;top:-800px;width:1800px;height:1600px;transform:translateX(1400px) rotateY(-90deg);", right),
      face("pxr-floor", "left:-1400px;top:-900px;width:2800px;height:1800px;transform:translateY(780px) rotateX(90deg);", ""),
      face("pxr-ceil", "left:-1400px;top:-900px;width:2800px;height:1800px;transform:translateY(-800px) rotateX(-90deg);", '<span class="pxr-lamp"></span><span class="pxr-lamp pxr-lamp--2"></span>'),
      deskTop,
      deskFront,
      laptop,
      interviewer,
      plant,
      board,
      softbox,
      tripod
    ];
    return room.join("");
  }

  function calmScene() {
    var back = [
      face("pxr-sign", "left:calc(50% - 240px);top:90px;width:480px;height:110px;", "<span>PRACHAT</span><small>Calm space</small>"),
      face("pxr-shelf", "left:120px;top:360px;width:300px;height:110px;", ""),
      face("pxr-frame", "right:120px;top:320px;width:300px;height:230px;", "<span></span>"),
      '<div class="pxr-prop pxr-prop--garden pxr-greenery" aria-hidden="true"></div>'
    ].join("");
    var left = [
      face("pxr-window pxr-window--soft", "left:70px;top:140px;width:640px;height:540px;", "<span class=\"pxr-window-glass\"></span><span class=\"pxr-window-frame\"></span>"),
      '<div class="pxr-prop pxr-prop--garden pxr-hanging" aria-hidden="true"><span></span><span></span></div>'
    ].join("");
    var right = [
      face("pxr-curtain", "right:20px;top:130px;width:520px;height:600px;", "")
    ].join("");
    var sofa = face("pxr-sofa", "left:-620px;top:-260px;width:1240px;height:520px;transform:translateZ(-1150px) translateY(250px);", [
      '<span class="pxr-sofa-back"></span>',
      '<span class="pxr-sofa-seat"></span>',
      '<span class="pxr-sofa-cushion pxr-sofa-cushion--l"></span>',
      '<span class="pxr-sofa-cushion pxr-sofa-cushion--r"></span>'
    ].join(""));
    var table = face("pxr-table", "left:-380px;top:-120px;width:760px;height:240px;transform:translateZ(-900px) translateY(300px) rotateX(90deg);", "");
    var rug = face("pxr-rug", "left:-700px;top:-350px;width:1400px;height:700px;transform:translateY(770px) rotateX(90deg);", "");
    var plant = face("pxr-plant pxr-plant--soft", "left:-1020px;top:-250px;width:260px;height:420px;transform:translateZ(-950px) translateY(250px);", '<span class="pxr-pot"></span>');
    var board = face("pxr-board pxr-board--calm", "left:-230px;top:-150px;width:460px;height:300px;transform:translateZ(-840px) translateY(-230px);",
      '<div class="pxr-board-head"><span>ONE SMALL THING</span><span class="pxr-board-dot" aria-hidden="true"></span></div>' +
      '<p class="pxr-board-text pxr-board-text--md"></p>' +
      '<div class="pxr-board-foot">Pause: tap the screen or press Back</div>');
    var room = [
      face("pxr-wall pxr-wall--back", "left:-1400px;top:-800px;width:2800px;height:1600px;transform:translateZ(-1800px);", back),
      face("pxr-wall pxr-wall--left", "left:-900px;top:-800px;width:1800px;height:1600px;transform:translateX(-1400px) rotateY(90deg);", left),
      face("pxr-wall pxr-wall--right", "left:-900px;top:-800px;width:1800px;height:1600px;transform:translateX(1400px) rotateY(-90deg);", right),
      face("pxr-floor pxr-floor--warm", "left:-1400px;top:-900px;width:2800px;height:1800px;transform:translateY(780px) rotateX(90deg);", ""),
      face("pxr-ceil", "left:-1400px;top:-900px;width:2800px;height:1800px;transform:translateY(-800px) rotateX(-90deg);", '<span class="pxr-lamp pxr-lamp--warm"></span>'),
      rug,
      table,
      sofa,
      plant,
      board,
      face("pxr-prop pxr-prop--garden pxr-planter", "left:-980px;top:-150px;width:300px;height:500px;transform:translateZ(-980px) translateY(260px);", "<span></span><span></span><span></span>")
    ];
    return room.join("");
  }

  function eyeMarkup(mode, eye) {
    return '<div class="pxr-eye pxr-eye--' + eye + '" data-eye="' + eye + '">' +
      '<div class="pxr-world">' +
      (mode === "calm" ? calmScene() : interviewScene()) +
      "</div>" +
      '<div class="pxr-reticle" aria-hidden="true"></div>' +
      "</div>";
  }

  function actionButtons(actions) {
    return (actions || []).map(function (action, index) {
      return '<button type="button" class="pxr-btn' + (action.primary ? " pxr-btn--primary" : "") + '" data-xr-action="' + escapeAttr(action.id) + '">' + escapeText(action.label) + "</button>";
    }).join("");
  }

  function sceneButtons(mode, active) {
    return presetsFor(mode).map(function (preset) {
      return '<button type="button" class="pxr-btn pxr-btn--quiet' + (preset.id === active ? " is-current" : "") + '" data-pxr-scene="' + escapeAttr(preset.id) + '">' + escapeText(preset.label) + "</button>";
    }).join("");
  }

  function escapeText(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function escapeAttr(value) {
    return escapeText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  var STYLE = [
    ".pxr-root{position:fixed;inset:0;z-index:2147483000;background:#02040a;color:#f8fafc;font-family:Inter,system-ui,-apple-system,'Segoe UI',Arial,sans-serif;overflow:hidden;touch-action:none;-webkit-user-select:none;user-select:none}",
    ".pxr-root *{box-sizing:border-box}",
    ".pxr-btn:focus,.pxr-btn:focus-visible{outline:4px solid #7dd3fc;outline-offset:4px}",
    ".pxr-eyes{position:absolute;inset:0;display:flex}",
    ".pxr-eye{position:relative;flex:1 1 50%;overflow:hidden;perspective:900px;perspective-origin:50% 50%;background:#05070d}",
    ".pxr-eye--right{border-left:1px solid rgba(148,163,184,.18)}",
    ".pxr-root[data-view='mono'] .pxr-eye--right{display:none}",
    ".pxr-root[data-view='mono'] .pxr-eye{flex:1 1 100%}",
    ".pxr-world{position:absolute;left:50%;top:50%;width:0;height:0;transform-style:preserve-3d;transform:rotateX(var(--rx,0deg)) rotateY(calc(var(--ry,0deg) + var(--eye-yaw,0deg)))}",
    ".pxr-face{position:absolute}",
    ".pxr-wall{background:#0b1220}",
    ".pxr-wall--back{background:linear-gradient(180deg,#101b2e 0%,#0b1424 60%,#070d17 100%);box-shadow:inset 0 0 220px rgba(0,0,0,.75)}",
    ".pxr-wall--left{background:linear-gradient(90deg,#0a111c,#0d1727)}",
    ".pxr-wall--right{background:linear-gradient(270deg,#0a111c,#0d1727)}",
    ".pxr-floor{background:#080d16;background-image:repeating-linear-gradient(0deg,rgba(148,163,184,.10) 0 2px,transparent 2px 130px),repeating-linear-gradient(90deg,rgba(148,163,184,.10) 0 2px,transparent 2px 130px)}",
    ".pxr-floor--warm{background:#d9c4a8;background-image:repeating-linear-gradient(90deg,rgba(120,86,54,.16) 0 2px,transparent 2px 90px)}",
    ".pxr-ceil{background:#060a11}",
    ".pxr-lamp{position:absolute;left:calc(50% - 260px);top:50%;width:520px;height:180px;border-radius:12px;background:linear-gradient(180deg,#e6f0ff,#93b4e8);opacity:.55;box-shadow:0 0 120px 60px rgba(147,197,253,.28)}",
    ".pxr-lamp--2{left:calc(25% - 130px)}",
    ".pxr-lamp--warm{left:calc(50% - 300px);background:linear-gradient(180deg,#fff6e6,#f3d7a8);box-shadow:0 0 140px 70px rgba(253,230,180,.38)}",
    ".pxr-sign{display:grid;place-content:center;gap:6px;text-align:center;border-radius:14px;background:linear-gradient(180deg,rgba(59,130,246,.22),rgba(59,130,246,.06));border:2px solid rgba(59,130,246,.45)}",
    ".pxr-sign span{font-weight:800;letter-spacing:8px;font-size:44px;color:#e8f1ff}",
    ".pxr-sign small{font-size:22px;letter-spacing:2px;color:#93b4e8}",
    ".pxr-strip{background:linear-gradient(90deg,transparent,rgba(59,130,246,.5),transparent)}",
    ".pxr-panel{background:rgba(255,255,255,.03);border:2px solid rgba(148,163,184,.16);border-radius:10px}",
    ".pxr-window{display:block;border-radius:8px;background:#0a1424;border:8px solid #1b2b42;overflow:hidden}",
    ".pxr-window-glass{position:absolute;inset:0;background:linear-gradient(180deg,#122744 0%,#1c3d63 55%,#2b5b86 100%)}",
    ".pxr-window-glass::after{content:'';position:absolute;inset:0;background-image:radial-gradient(circle at 22% 68%,rgba(255,226,150,.75) 2px,transparent 3px),radial-gradient(circle at 55% 74%,rgba(255,226,150,.6) 2px,transparent 3px),radial-gradient(circle at 78% 64%,rgba(255,226,150,.5) 2px,transparent 3px)}",
    ".pxr-window-frame{position:absolute;inset:0;background:linear-gradient(90deg,transparent calc(50% - 5px),#1b2b42 calc(50% - 5px) calc(50% + 5px),transparent calc(50% + 5px)),linear-gradient(180deg,transparent calc(45% - 5px),#1b2b42 calc(45% - 5px) calc(45% + 5px),transparent calc(45% + 5px))}",
    ".pxr-window--soft{background:#efe3d3;border-color:#c9ae8c}",
    ".pxr-window--soft .pxr-window-glass{background:linear-gradient(180deg,#ffe9c8,#f6cfa0 60%,#e2b283)}",
    ".pxr-window--soft .pxr-window-frame{background:linear-gradient(90deg,transparent calc(50% - 5px),#c9ae8c calc(50% - 5px) calc(50% + 5px),transparent calc(50% + 5px)),linear-gradient(180deg,transparent calc(45% - 5px),#c9ae8c calc(45% - 5px) calc(45% + 5px),transparent calc(45% + 5px))}",
    ".pxr-poster{display:grid;place-content:center;text-align:center;border-radius:6px;background:#0d1826;border:10px solid #22344c;color:#8fb6e8;font-size:44px;line-height:1.25;letter-spacing:2px}",
    ".pxr-frame{display:grid;place-content:center;border-radius:6px;background:#f3e6d3;border:12px solid #b58a5e}",
    ".pxr-frame span{display:block;width:200px;height:120px;border-radius:4px;background:linear-gradient(180deg,#f8d7ae,#dcae7f)}",
    ".pxr-shelf{background:#b58a5e;border-radius:6px;box-shadow:0 12px 0 rgba(0,0,0,.18)}",
    ".pxr-curtain{background:repeating-linear-gradient(90deg,#e7d3bb 0 40px,#dcc2a4 40px 80px);opacity:.9}",
    ".pxr-desk-top{background:linear-gradient(180deg,#24374f,#182739);border-radius:6px}",
    ".pxr-desk-front{background:linear-gradient(180deg,#152338,#0f1a29);border-radius:6px;box-shadow:0 30px 60px rgba(0,0,0,.5)}",
    ".pxr-desk-badge{position:absolute;left:38px;top:50%;transform:translateY(-50%);font-size:26px;letter-spacing:3px;color:#6f93bf}",
    ".pxr-laptop{background:linear-gradient(180deg,#1b3552,#0d1e33);border:6px solid #2c4a6d;border-radius:8px;box-shadow:0 0 60px rgba(59,130,246,.35)}",
    ".pxr-person{pointer-events:none}",
    ".pxr-chair{position:absolute;left:50%;top:190px;width:380px;height:430px;margin-left:-190px;border-radius:150px 150px 24px 24px;background:#131f30;border:3px solid #1e3049}",
    ".pxr-body{position:absolute;left:50%;top:250px;width:330px;height:330px;margin-left:-165px;border-radius:110px 110px 26px 26px;background:linear-gradient(180deg,#2b4f7d,#1d3a5f)}",
    ".pxr-arm{position:absolute;top:300px;width:78px;height:230px;border-radius:40px;background:linear-gradient(180deg,#25456c,#1a3352)}",
    ".pxr-arm--l{left:96px;transform:rotate(8deg)}",
    ".pxr-arm--r{right:96px;transform:rotate(-8deg)}",
    ".pxr-neck{position:absolute;left:50%;top:222px;width:70px;height:60px;margin-left:-35px;border-radius:20px;background:#c99b78}",
    ".pxr-head{position:absolute;left:50%;top:120px;width:150px;height:180px;margin-left:-75px;border-radius:80px 80px 70px 70px;background:linear-gradient(180deg,#dfb191,#c99b78)}",
    ".pxr-hair{position:absolute;left:50%;top:104px;width:170px;height:96px;margin-left:-85px;border-radius:90px 90px 26px 26px;background:#1b2230}",
    ".pxr-eye-dot{position:absolute;top:96px;width:13px;height:13px;border-radius:50%;background:#2a2118}",
    ".pxr-mouth{position:absolute;left:50%;top:140px;width:38px;height:7px;margin-left:-19px;border-radius:6px;background:#a9745a}",
    ".pxr-badge{position:absolute;left:50%;top:430px;width:64px;height:64px;margin-left:-32px;border-radius:50%;background:#3b82f6;color:#fff;font-weight:800;font-size:24px;display:grid;place-items:center;letter-spacing:1px}",
    ".pxr-plant .pxr-pot{position:absolute;left:50%;bottom:0;width:150px;height:130px;margin-left:-75px;border-radius:12px 12px 22px 22px;background:linear-gradient(180deg,#8a5a3b,#6c452c)}",
    ".pxr-plant::before,.pxr-plant::after{content:'';position:absolute;left:50%;width:120px;height:220px;margin-left:-70px;border-radius:60% 40% 55% 45%;background:linear-gradient(180deg,#2f7a55,#1d5a3d)}",
    ".pxr-plant::before{top:40px;transform:rotate(-16deg)}",
    ".pxr-plant::after{top:20px;margin-left:-10px;transform:rotate(14deg);background:linear-gradient(180deg,#3d9568,#25694a)}",
    ".pxr-plant--soft::before{background:linear-gradient(180deg,#7fa87e,#5c8060)}",
    ".pxr-plant--soft::after{background:linear-gradient(180deg,#8fb78b,#6a8f6c)}",
    ".pxr-sofa{pointer-events:none}",
    ".pxr-sofa-back{position:absolute;left:50%;top:0;width:1240px;height:300px;margin-left:-620px;border-radius:80px 80px 20px 20px;background:linear-gradient(180deg,#c9a07a,#b08a63)}",
    ".pxr-sofa-seat{position:absolute;left:50%;top:250px;width:1180px;height:190px;margin-left:-590px;border-radius:28px;background:linear-gradient(180deg,#d3ad88,#bd9268)}",
    ".pxr-sofa-cushion{position:absolute;top:110px;width:300px;height:180px;border-radius:26px;background:linear-gradient(180deg,#e5c7a8,#d0ac87);box-shadow:inset 0 -8px 0 rgba(0,0,0,.06)}",
    ".pxr-sofa-cushion--l{left:120px}",
    ".pxr-sofa-cushion--r{right:120px}",
    ".pxr-table{background:linear-gradient(180deg,#c9a27c,#a87f5b);border-radius:16px}",
    ".pxr-rug{background:radial-gradient(ellipse at center,#efe0cd 0%,#e3cfb4 62%,#dcc6a8 100%);border-radius:50%;opacity:.9}",
    ".pxr-board{padding:14px 16px 12px;border-radius:12px;background:linear-gradient(180deg,rgba(10,18,32,.97),rgba(6,12,22,.97));border:2px solid rgba(59,130,246,.65);box-shadow:0 0 70px rgba(59,130,246,.35);display:flex;flex-direction:column;justify-content:space-between;gap:6px}",
    ".pxr-board--calm{border-color:rgba(180,140,96,.8);box-shadow:0 0 70px rgba(210,176,130,.32);background:linear-gradient(180deg,rgba(60,45,32,.95),rgba(40,30,22,.96))}",
    ".pxr-board-head{display:flex;align-items:center;justify-content:space-between;font-size:12px;letter-spacing:2px;color:#93b4e8}",
    ".pxr-board--calm .pxr-board-head{color:#f0dcbe}",
    ".pxr-board-dot{width:9px;height:9px;border-radius:50%;background:#10b981;box-shadow:0 0 10px #10b981}",
    ".pxr-board-text{margin:0;color:#f2f7ff;font-size:26px;line-height:1.3;font-weight:600;overflow:hidden}",
    ".pxr-board-text--sm{font-size:19px}",
    ".pxr-board-text--xs{font-size:16px;font-weight:500}",
    ".pxr-board--calm .pxr-board-text{color:#fff7ec}",
    ".pxr-board-foot{font-size:11px;letter-spacing:1px;color:#7d94b5}",
    ".pxr-reticle{position:absolute;left:50%;top:50%;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;background:rgba(255,255,255,.55);box-shadow:0 0 8px rgba(255,255,255,.5);pointer-events:none}",
    ".pxr-root[data-phase='idle'] .pxr-eyes{opacity:.18;filter:blur(2px)}",
    ".pxr-panel-screen{position:absolute;inset:0;display:grid;place-items:center;padding:18px;background:radial-gradient(circle at 50% 30%,rgba(30,58,95,.9),rgba(2,4,10,.97) 70%);z-index:5}",
    ".pxr-card{width:min(560px,100%);max-height:calc(100% - 12px);overflow:auto;background:rgba(9,16,28,.96);border:1px solid rgba(96,165,250,.4);border-radius:18px;padding:22px;box-shadow:0 24px 80px rgba(0,0,0,.6)}",
    ".pxr-card h2{margin:0 0 6px;font-size:26px;line-height:1.2}",
    ".pxr-card p{margin:0 0 12px;font-size:15px;line-height:1.55;color:#c9d7ea}",
    ".pxr-card .pxr-fine{font-size:13px;color:#93a7c4}",
    ".pxr-btn{display:block;width:100%;margin:8px 0 0;padding:14px 16px;border-radius:12px;border:1px solid rgba(148,163,184,.4);background:rgba(148,163,184,.12);color:#f8fafc;font-size:16px;font-weight:700;cursor:pointer;text-align:center;min-height:48px}",
    ".pxr-btn:hover,.pxr-btn:focus-visible{background:rgba(96,165,250,.28);border-color:#60a5fa;outline:3px solid rgba(96,165,250,.45);outline-offset:2px}",
    ".pxr-btn--primary{background:#2563eb;border-color:#3b82f6}",
    ".pxr-btn--quiet{background:transparent;font-weight:600}",
    ".pxr-row{display:flex;gap:10px;flex-wrap:wrap}",
    ".pxr-row .pxr-btn{flex:1 1 160px}",
    ".pxr-badge-line{display:inline-block;margin:0 0 10px;padding:5px 12px;border-radius:999px;background:rgba(16,185,129,.16);border:1px solid rgba(16,185,129,.5);color:#6ee7b7;font-size:12px;letter-spacing:1px}",
    ".pxr-listen{display:inline-flex;align-items:center;gap:8px;margin-top:10px;font-size:13px;color:#93a7c4}",
    ".pxr-listen i{width:10px;height:10px;border-radius:50%;background:#475569;display:inline-block}",
    ".pxr-listen i.is-on{background:#ef4444;box-shadow:0 0 12px #ef4444;animation:pxr-pulse 1s infinite}",
    ".pxr-status{position:absolute;left:0;right:0;bottom:10px;margin:0 auto;max-width:min(620px,94%);text-align:center;font-size:13px;color:#cfe0f5;text-shadow:0 2px 8px #000;pointer-events:none;z-index:6}",
    ".pxr-toast{position:absolute;left:50%;top:16px;transform:translate(-50%,-16px);max-width:min(560px,92%);padding:10px 16px;border-radius:12px;background:#1e293b;border:1px solid #64748b;color:#f8fafc;font-size:14px;line-height:1.4;opacity:0;transition:opacity .2s ease,transform .2s ease;pointer-events:none;z-index:8}",
    ".pxr-toast.is-on{opacity:1;transform:translate(-50%,0)}",
    ".pxr-count{position:absolute;inset:0;display:grid;place-items:center;font-size:96px;font-weight:800;color:#e2e8f0;background:rgba(2,4,10,.9);z-index:7}",
    ".pxr-hidden{display:none!important}",
    "@keyframes pxr-pulse{50%{opacity:.35}}",
    "@media (prefers-reduced-motion: reduce){.pxr-listen i.is-on{animation:none}.pxr-toast{transition:none}}",
    "@media (max-width:560px){.pxr-card{padding:16px;border-radius:14px}.pxr-card h2{font-size:22px}}",
    ".pxr-chip{position:absolute;right:10px;top:10px;z-index:6;padding:10px 18px;border-radius:999px;background:rgba(15,23,42,.88);border:1px solid rgba(148,163,184,.6);color:#f8fafc;font-size:14px;font-weight:700;min-height:44px;cursor:pointer}",
    ".pxr-chip:focus-visible{outline:3px solid #7dd3fc;outline-offset:3px}",
    ".pxr-root[data-phase='idle'] .pxr-chip,.pxr-root[data-phase='paused'] .pxr-chip{display:none}",
    ".pxr-input{width:100%;margin:6px 0 0;padding:12px;border-radius:10px;border:1px solid rgba(148,163,184,.5);background:rgba(15,23,42,.9);color:#f8fafc;font-size:16px;font-family:inherit;resize:vertical;min-height:64px}",
    ".pxr-input:focus{outline:3px solid #60a5fa;outline-offset:2px}",
    ".pxr-help{margin:12px 0 0;font-size:13px;color:#c9d7ea}",
    ".pxr-help summary{cursor:pointer;padding:8px 0;font-weight:700;color:#93c5fd}",
    ".pxr-help ul{margin:6px 0 0 18px;padding:0;line-height:1.6}",
    ".pxr-scenes{margin-top:10px}",
    ".pxr-scenes .pxr-btn.is-current{border-color:#3b82f6;background:rgba(59,130,246,.32)}",
    ".pxr-prop{display:none;position:absolute}",
    ".pxr-root[data-scene='studio'] .pxr-prop--studio,",
    ".pxr-root[data-scene='office'] .pxr-prop--office,",
    ".pxr-root[data-scene='garden'] .pxr-prop--garden{display:block}",
    ".pxr-softbox span{display:block;width:100%;height:100%;border-radius:16px;background:linear-gradient(180deg,#ffffff,#e8eef7);border:6px solid #cfd8e3;box-shadow:0 0 140px 60px rgba(255,255,255,.5)}",
    ".pxr-tripod span:nth-child(1){position:absolute;left:50%;top:0;width:120px;height:120px;margin-left:-60px;border-radius:12px;background:#20262e;border:4px solid #39414b}",
    ".pxr-tripod span:nth-child(2){position:absolute;left:50%;top:118px;width:12px;height:250px;margin-left:-6px;background:#39414b}",
    ".pxr-tripod span:nth-child(3){position:absolute;left:50%;bottom:0;width:180px;height:14px;margin-left:-90px;border-radius:8px;background:#39414b}",
    ".pxr-onair{right:210px;top:90px;width:300px;height:90px;border-radius:12px;background:#b91c1c;color:#fff;font-weight:800;letter-spacing:5px;font-size:34px;display:grid;place-items:center;box-shadow:0 0 70px rgba(185,28,28,.55)}",
    ".pxr-bookcase{right:150px;top:250px;width:460px;height:820px;border-radius:8px;background:linear-gradient(180deg,#5a4433,#3f2f23);border:8px solid #2f2318;display:flex;flex-direction:column;justify-content:space-around;padding:20px}",
    ".pxr-bookcase span{display:block;height:14px;border-radius:4px;background:#8a6a4c}",
    ".pxr-planter span{position:absolute;bottom:180px;width:90px;height:280px;border-radius:60% 40% 55% 45%;background:linear-gradient(180deg,#6f9c62,#4d7a44)}",
    ".pxr-planter span:nth-child(1){left:10px;transform:rotate(-14deg)}",
    ".pxr-planter span:nth-child(2){left:110px;transform:rotate(6deg)}",
    ".pxr-planter span:nth-child(3){left:200px;transform:rotate(18deg)}",
    ".pxr-greenery{left:0;top:900px;width:100%;height:520px;background:linear-gradient(180deg,rgba(111,156,98,0),rgba(90,130,80,.55))}",
    ".pxr-root[data-scene='garden'] .pxr-sign{background:linear-gradient(180deg,rgba(76,120,64,.26),rgba(76,120,64,.06));border-color:rgba(76,120,64,.5)}",
    ".pxr-root[data-scene='garden'] .pxr-sign span{color:#2f4a2a}",
    ".pxr-root[data-scene='garden'] .pxr-sign small{color:#4a6b43}",
    ".pxr-hero{display:block;width:100%;height:auto;border-radius:12px;margin:0 0 14px;border:1px solid rgba(148,163,184,.35);background:#0f172a}",
    ".pxr-hanging{left:520px;top:0;width:120px;height:260px}",
    ".pxr-hanging span:nth-child(1){position:absolute;left:50%;top:0;width:4px;height:120px;margin-left:-2px;background:#8a6d52}",
    ".pxr-hanging span:nth-child(2){position:absolute;left:50%;top:110px;width:110px;height:150px;margin-left:-55px;border-radius:20px 20px 60% 60%;background:linear-gradient(180deg,#7fae6f,#4d7a44)}",
    ".pxr-root[data-scene='studio'] .pxr-wall--back{background:linear-gradient(180deg,#8b939e 0%,#767d88 60%,#5f666f 100%);box-shadow:inset 0 0 200px rgba(0,0,0,.28)}",
    ".pxr-root[data-scene='studio'] .pxr-wall--left{background:linear-gradient(90deg,#5f666f,#767d88)}",
    ".pxr-root[data-scene='studio'] .pxr-wall--right{background:linear-gradient(270deg,#5f666f,#767d88)}",
    ".pxr-root[data-scene='studio'] .pxr-floor{background:#3a3f47;background-image:repeating-linear-gradient(90deg,rgba(255,255,255,.05) 0 2px,transparent 2px 90px)}",
    ".pxr-root[data-scene='studio'] .pxr-ceil{background:#59606b}",
    ".pxr-root[data-scene='studio'] .pxr-lamp{background:linear-gradient(180deg,#ffffff,#dbe7f5);opacity:.85;box-shadow:0 0 160px 80px rgba(255,255,255,.4)}",
    ".pxr-root[data-scene='studio'] .pxr-poster,.pxr-root[data-scene='studio'] .pxr-window{display:none}",
    ".pxr-root[data-scene='studio'] .pxr-desk-top{background:linear-gradient(180deg,#39404a,#2b3139)}",
    ".pxr-root[data-scene='studio'] .pxr-desk-front{background:linear-gradient(180deg,#2b3139,#20252b)}",
    ".pxr-root[data-scene='office'] .pxr-wall--back{background:linear-gradient(180deg,#4a3a2c,#3b2f26 60%,#2f261f)}",
    ".pxr-root[data-scene='office'] .pxr-wall--left{background:linear-gradient(90deg,#2f261f,#3b2f26)}",
    ".pxr-root[data-scene='office'] .pxr-wall--right{background:linear-gradient(270deg,#2f261f,#3b2f26)}",
    ".pxr-root[data-scene='office'] .pxr-floor{background:#2a231d;background-image:repeating-linear-gradient(90deg,rgba(240,196,138,.12) 0 2px,transparent 2px 110px)}",
    ".pxr-root[data-scene='office'] .pxr-ceil{background:#1c1814}",
    ".pxr-root[data-scene='office'] .pxr-lamp{background:linear-gradient(180deg,#ffe6c0,#f0c48a);box-shadow:0 0 140px 70px rgba(240,196,138,.3)}",
    ".pxr-root[data-scene='office'] .pxr-poster{display:none}",
    ".pxr-root[data-scene='office'] .pxr-sign{border-color:rgba(240,196,138,.5);background:linear-gradient(180deg,rgba(240,196,138,.22),rgba(240,196,138,.05))}",
    ".pxr-root[data-scene='office'] .pxr-sign span{color:#ffe9cd}",
    ".pxr-root[data-scene='office'] .pxr-sign small{color:#e0b98c}",
    ".pxr-root[data-scene='garden'] .pxr-wall--back{background:linear-gradient(180deg,#dfe9d5,#cfdcc2 60%,#bccbaf)}",
    ".pxr-root[data-scene='garden'] .pxr-wall--left{background:linear-gradient(90deg,#c2cfb4,#d5e0c8)}",
    ".pxr-root[data-scene='garden'] .pxr-wall--right{background:linear-gradient(270deg,#c2cfb4,#d5e0c8)}",
    ".pxr-root[data-scene='garden'] .pxr-floor--warm{background:#b9a88c}",
    ".pxr-root[data-scene='garden'] .pxr-ceil{background:#eef3e7}",
    ".pxr-root[data-scene='garden'] .pxr-lamp--warm{background:linear-gradient(180deg,#ffffff,#e7f2da);box-shadow:0 0 160px 80px rgba(255,255,255,.5)}",
    ".pxr-root[data-scene='garden'] .pxr-frame{display:none}",
    ".pxr-root[data-scene='garden'] .pxr-window--soft .pxr-window-glass{background:linear-gradient(180deg,#eaf7d8,#bcd99b 60%,#8fbd6f)}"
  ].join("");

  /* ------------------------------------------------------------------ */
  /* Overlay build / controls                                           */
  /* ------------------------------------------------------------------ */

  function build() {
    var style = document.createElement("style");
    style.id = "pxr-style";
    style.textContent = STYLE;

    root = document.createElement("div");
    root.className = "pxr-root";
    root.setAttribute("data-phase", "idle");
    root.setAttribute("data-view", cfg.stereo === "mono" ? "mono" : "stereo");
    root.setAttribute("data-scene", currentScene);
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", cfg.title + " - immersive room");
    root.innerHTML = [
      '<div class="pxr-eyes">',
      eyeMarkup(cfg.mode, "left"),
      eyeMarkup(cfg.mode, "right"),
      "</div>",
      '<p class="pxr-status" role="status" aria-live="polite"></p>',
      '<div class="pxr-toast" role="alert"></div>',
      '<div class="pxr-panel-screen pxr-start">',
      '<div class="pxr-card">',
      cfg.hero ? '<img class="pxr-hero" src="' + escapeAttr(cfg.hero) + '" alt="" width="1024" height="576" loading="lazy" decoding="async">' : "",
      '<span class="pxr-badge-line">' + escapeText(cfg.badge || "HEADSET MODE") + "</span>",
      "<h2>" + escapeText(cfg.title) + "</h2>",
      "<p>" + escapeText(cfg.subtitle) + "</p>",
      '<p class="pxr-fine">' + escapeText(cfg.instructions || "Put your phone in a headset. Look around to see the room. With a remote or a Bluetooth keypad: arrow keys look around, the OK button picks an option, the Back button pauses or leaves. On a touch screen, tap for controls.") + "</p>",
      '<p class="pxr-fine">' + escapeText(capabilityLine()) + "</p>",
      '<p class="pxr-fine pxr-xr-support"></p>',
      cfg.disclaimer ? '<p class="pxr-fine">' + escapeText(cfg.disclaimer) + "</p>" : "",
      '<p class="pxr-fine">Choose the room:</p>',
      '<div class="pxr-row pxr-scenes" role="group" aria-label="Choose the room">' + sceneButtons(cfg.mode, currentScene) + "</div>",
      '<button type="button" class="pxr-btn pxr-btn--primary" data-pxr="start">' + escapeText(cfg.startLabel || "Enter the room") + "</button>",
      '<div class="pxr-row pxr-xr-row pxr-hidden">',
      '<button type="button" class="pxr-btn" data-pxr="webxr">Open with WebXR (test)</button>',
      "</div>",
      '<div class="pxr-row">',
      '<button type="button" class="pxr-btn" data-pxr="view">Mono (one view)</button>',
      '<button type="button" class="pxr-btn pxr-btn--quiet" data-pxr="exit">Exit</button>',
      "</div>",
      "</div>",
      "</div>",
      '<div class="pxr-panel-screen pxr-menu pxr-hidden">',
      '<div class="pxr-card" role="group" aria-label="Room controls">',
      '<span class="pxr-badge-line">PAUSED</span>',
      "<h2>Controls</h2>",
      '<p class="pxr-fine">' + escapeText(cfg.pauseNote || "The room stays where you left it. Choose an action, or exit at any time.") + "</p>",
      '<button type="button" class="pxr-btn pxr-btn--primary" data-pxr="resume">Resume the room</button>',
      actionButtons(cfg.actions),
      '<p class="pxr-fine">Change the room</p>',
      '<div class="pxr-row pxr-scenes" role="group" aria-label="Change the room">' + sceneButtons(cfg.mode, currentScene) + "</div>",
      '<p class="pxr-fine">Type instead of speaking</p>',
      '<label class="pxr-hidden" for="pxr-prompt-box">Type a message for the room</label>',
      '<textarea id="pxr-prompt-box" class="pxr-input" rows="2" placeholder="Write one short sentence"></textarea>',
      '<button type="button" class="pxr-btn" data-pxr="send">Send my words</button>',
      '<div class="pxr-row">',
      '<button type="button" class="pxr-btn" data-pxr="sound">Sound: off</button>',
      '<button type="button" class="pxr-btn" data-pxr="view">Toggle mono / headset view</button>',
      "</div>",
      '<div class="pxr-row">',
      '<button type="button" class="pxr-btn" data-pxr="recenter">Re-centre view</button>',
      '<button type="button" class="pxr-btn pxr-hidden" data-pxr="webxr">Headset (WebXR)</button>',
      "</div>",
      '<button type="button" class="pxr-btn pxr-btn--quiet" data-pxr="exit">Exit the room</button>',
      '<details class="pxr-help"><summary>Remote and key help</summary><ul>',
      "<li>Back button: pause. Back again: exit.</li>",
      "<li>OK or Enter: press the main button.</li>",
      "<li>Arrow buttons or the D-pad: look around.</li>",
      "<li>Tab, Shift + arrow, or the pad shoulders: move the focus ring.</li>",
      "<li>Voice key (if it has one): start and stop voice input.</li>",
      "</ul></details>",
      '<p class="pxr-listen"><i aria-hidden="true"></i><span>Voice input: ' + (capabilities().speechIn ? "available" : "not available here") + "</span></p>",
      "</div>",
      "</div>",
      '<button type="button" class="pxr-chip" data-pxr="exit" aria-label="Exit the room">Exit</button>',
      '<div class="pxr-count pxr-hidden" aria-hidden="true">3</div>'
    ].join("");

    document.head.appendChild(style);
    document.body.appendChild(root);

    el.eyes = root.querySelector(".pxr-eyes");
    el.boards = root.querySelectorAll(".pxr-board-text");
    el.startScreen = root.querySelector(".pxr-start");
    el.menu = root.querySelector(".pxr-menu");
    el.status = root.querySelector(".pxr-status");
    el.toast = root.querySelector(".pxr-toast");
    el.count = root.querySelector(".pxr-count");
    el.listenDot = root.querySelector(".pxr-listen i");
    el.startBtn = root.querySelector('[data-pxr="start"]');
    el.support = root.querySelector(".pxr-xr-support");
    el.prompt = root.querySelector("#pxr-prompt-box");
    el.soundBtn = root.querySelector('[data-pxr="sound"]');
    el.xrRows = root.querySelectorAll('.pxr-xr-row, [data-pxr="webxr"]');
    refreshSupport();
  }

  /* Tell the user what this device and this browser can do. */
  function refreshSupport() {
    if (!root || !el.support) return;
    var caps = capabilities();
    var parts = [];
    parts.push(caps.gyro ? "Gyroscope: ready." : "Gyroscope: not found. Drag to look.");
    parts.push(caps.gamepad ? "Game pad: ready when connected." : "Game pad: not available here.");
    parts.push(caps.speechIn ? "Voice input: ready." : "Voice input: use the text box.");
    el.support.textContent = parts.join(" ");
    if (!global.PraeXRWebXR) return;
    global.PraeXRWebXR.probe().then(function (state) {
      if (!root || !el.support) return;
      if (!state.vr) {
        el.support.textContent += " WebXR head tracking is not available in this browser. The split-screen view is used.";
        return;
      }
      el.support.textContent += " This browser can start a real WebXR session. That mode is new and not yet tested on a headset.";
      Array.prototype.forEach.call(el.xrRows || [], function (node) {
        node.classList.remove("pxr-hidden");
      });
    }).catch(function () {});
  }

  function escapeText(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function setBoard(text) {
    var clean = String(text == null ? "" : text).trim();
    var size = clean.length > 320 ? " pxr-board-text--xs" : clean.length > 170 ? " pxr-board-text--sm" : "";
    Array.prototype.forEach.call(el.boards || [], function (node) {
      node.className = "pxr-board-text" + size;
      node.textContent = clean || "Ready when you are.";
    });
    if (global.PraeXRWebXR && global.PraeXRWebXR.status().running) {
      try { global.PraeXRWebXR.setText(clean); } catch (error) {}
    }
  }

  /* ------------------------------------------------------------------ */
  /* Room preset, quiet sound and the WebXR hand-off                    */
  /* ------------------------------------------------------------------ */

  function setScene(id) {
    if (!root || !cfg) return;
    var found = presetsFor(cfg.mode).filter(function (preset) { return preset.id === id; })[0];
    if (!found) return;
    currentScene = found.id;
    root.setAttribute("data-scene", found.id);
    Array.prototype.forEach.call(root.querySelectorAll("[data-pxr-scene]"), function (button) {
      button.classList.toggle("is-current", button.getAttribute("data-pxr-scene") === found.id);
    });
    toast("Room: " + found.label + ".");
    if (global.PraeXRWebXR && global.PraeXRWebXR.status().running) {
      try { global.PraeXRWebXR.setPreset(found.id); } catch (error) {}
    }
  }

  /* A quiet room tone, made with the phone's own sound engine.
     No sound file is downloaded and nothing plays until the user asks. */
  var audio = { ctx: null, gain: null, nodes: [], on: false };

  function soundOn() {
    var Ctx = global.AudioContext || global.webkitAudioContext;
    if (!Ctx) {
      toast("This device has no sound engine.");
      return;
    }
    try {
      if (!audio.ctx) audio.ctx = new Ctx();
      var ctx = audio.ctx;
      if (ctx.state === "suspended" && ctx.resume) ctx.resume();
      var gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
      var filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 620;
      filter.Q.value = 0.7;
      filter.connect(gain);
      [110, 164.81].forEach(function (freq, index) {
        var oscillator = ctx.createOscillator();
        oscillator.type = "sine";
        oscillator.frequency.value = freq;
        var voiceGain = ctx.createGain();
        voiceGain.gain.value = index === 0 ? 0.16 : 0.1;
        var slow = ctx.createOscillator();
        slow.frequency.value = 0.06 + index * 0.02;
        var slowGain = ctx.createGain();
        slowGain.gain.value = 0.05;
        slow.connect(slowGain);
        slowGain.connect(voiceGain.gain);
        slow.start();
        oscillator.connect(voiceGain);
        voiceGain.connect(filter);
        oscillator.start();
        audio.nodes.push(oscillator, slow);
      });
      gain.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 2.5);
      audio.gain = gain;
      audio.on = true;
    } catch (error) {
      toast("Sound could not start.");
    }
  }

  function soundOff() {
    if (!audio.ctx || !audio.on) {
      audio.on = false;
      return;
    }
    try {
      var gain = audio.gain;
      gain.gain.cancelScheduledValues(audio.ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0, audio.ctx.currentTime + 0.8);
      var nodes = audio.nodes;
      setTimeout(function () {
        nodes.forEach(function (node) { try { node.stop(); } catch (error) {} });
      }, 900);
    } catch (error) {}
    audio.nodes = [];
    audio.gain = null;
    audio.on = false;
  }

  function updateSoundLabel() {
    if (el.soundBtn) el.soundBtn.textContent = audio.on ? "Sound: on" : "Sound: off";
  }

  function toggleSound() {
    if (audio.on) {
      soundOff();
      toast("Sound is off.");
    } else {
      soundOn();
      if (audio.on) toast("A quiet room tone is on. Use the same button to stop it.");
    }
    updateSoundLabel();
  }

  function startWebXR() {
    if (!cfg) return;
    if (!global.PraeXRWebXR) {
      toast("The WebXR part did not load. Reload the page and try again.");
      return;
    }
    var node = root ? root.querySelector(".pxr-board-text") : null;
    var text = node ? node.textContent : cfg.initialBoard;
    setStatus("Starting a WebXR session...");
    global.PraeXRWebXR.start({
      mode: cfg.mode,
      preset: currentScene,
      text: text,
      onEnd: function () {
        toast("The headset session ended. The split-screen room is still here.");
      }
    }).then(function (result) {
      if (!result || !result.ok) {
        var message = result && result.message ? result.message : "The WebXR session could not start. The split-screen room still works.";
        setStatus(message);
        toast(message);
        return;
      }
      toast("Headset session started. Use the headset menu to leave.");
    }).catch(function () {
      toast("The WebXR session could not start. The split-screen room still works.");
    });
  }

  function setStatus(text) {
    if (el.status) el.status.textContent = String(text || "");
  }

  var toastTimer = 0;
  function toast(text) {
    if (!el.toast) return;
    el.toast.textContent = String(text || "");
    el.toast.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (el.toast) el.toast.classList.remove("is-on");
    }, 5200);
  }

  function applyLook() {
    if (!root) return;
    var yaw = drag.yaw + gyro.yaw + gyro.offsetYaw;
    var pitch = drag.pitch + gyro.pitch + gyro.offsetPitch;
    pitch = Math.max(-55, Math.min(55, pitch));
    root.style.setProperty("--ry", yaw.toFixed(2) + "deg");
    root.style.setProperty("--rx", pitch.toFixed(2) + "deg");
  }

  function recenter() {
    gyro.offsetYaw = -gyro.yaw;
    gyro.offsetPitch = -gyro.pitch;
    drag.yaw = 0;
    drag.pitch = 0;
    applyLook();
    toast("View re-centred.");
  }

  function setView(view) {
    if (!root) return;
    root.setAttribute("data-view", view);
    Array.prototype.forEach.call(root.querySelectorAll('[data-pxr="view"]'), function (button) {
      button.textContent = view === "mono" ? "Headset view (two eyes)" : "Mono (one view)";
    });
    toast(view === "mono" ? "Single view. Easier to read and to hold." : "Headset view. Put the phone in the headset.");
  }

  function onOrientation(event) {
    if (!root || root.getAttribute("data-phase") !== "run") return;
    if (event.alpha == null && event.beta == null && event.gamma == null) return;
    var look = orientationToLook(event.beta || 0, event.gamma || 0, event.alpha || 0);
    if (!isFinite(look.yaw) || !isFinite(look.pitch)) return;
    if (!gyro.base) {
      gyro.base = true;
      gyro.offsetYaw = -look.yaw;
      gyro.offsetPitch = -look.pitch;
    }
    gyro.events += 1;
    gyro.yaw = look.yaw;
    gyro.pitch = look.pitch;
    applyLook();
  }

  function enableGyro() {
    if (!capabilities().gyro || gyro.bound) return;
    var start = function () {
      gyro.bound = true;
      global.addEventListener("deviceorientation", onOrientation, true);
    };
    try {
      if (global.DeviceOrientationEvent && typeof global.DeviceOrientationEvent.requestPermission === "function") {
        global.DeviceOrientationEvent.requestPermission().then(function (result) {
          if (result === "granted") start();
          else setStatus("Motion permission was blocked. Drag the screen to look around.");
        }).catch(function () {
          setStatus("Motion permission was blocked. Drag the screen to look around.");
        });
      } else {
        start();
      }
    } catch (error) {
      start();
    }
  }

  function requestFullscreen() {
    try {
      var node = document.documentElement;
      var fn = node.requestFullscreen || node.webkitRequestFullscreen;
      if (fn) {
        var result = fn.call(node, { navigationUI: "hide" });
        if (result && typeof result.catch === "function") result.catch(function () {});
      }
    } catch (error) {}
  }

  function exitFullscreen() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        var result = document.exitFullscreen();
        if (result && typeof result.catch === "function") result.catch(function () {});
      }
    } catch (error) {}
  }

  function lockLandscape(on) {
    try {
      if (global.screen && global.screen.orientation) {
        if (on && typeof global.screen.orientation.lock === "function") {
          var result = global.screen.orientation.lock("landscape");
          if (result && typeof result.catch === "function") result.catch(function () {});
        } else if (!on && typeof global.screen.orientation.unlock === "function") {
          global.screen.orientation.unlock();
        }
      }
    } catch (error) {}
  }

  function begin() {
    if (!root) return;
    el.startScreen.classList.add("pxr-hidden");
    root.setAttribute("data-phase", "run");
    requestFullscreen();
    lockLandscape(root.getAttribute("data-view") === "stereo");
    enableGyro();
    setStatus("Look around to explore. Tap the screen to pause and see controls.");
    var go = function () {
      if (!root) return;
      if (!cfg.onStart) {
        say(cfg.initialBoard);
        return;
      }
      busy = true;
      setStatus("Getting ready...");
      Promise.resolve()
        .then(function () { return cfg.onStart(); })
        .then(function (first) {
          busy = false;
          if (!root) return;
          if (first) {
            setBoard(first);
            say(first);
          }
          setStatus("Answer out loud or tap the screen for controls.");
        })
        .catch(function () {
          busy = false;
          if (!root) return;
          var message = "The service did not answer just now. You can still practise in this room, or type in the app.";
          setBoard(message);
          setStatus(message);
        });
    };
    if (root.getAttribute("data-view") === "stereo") {
      runCountdown(3, go);
    } else {
      go();
    }
  }

  function runCountdown(from, done) {
    if (!el.count) {
      done();
      return;
    }
    var left = from;
    el.count.classList.remove("pxr-hidden");
    el.count.textContent = String(left);
    setStatus("Put the phone in the headset now.");
    clearInterval(countdownTimer);
    countdownTimer = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        clearInterval(countdownTimer);
        el.count.classList.add("pxr-hidden");
        done();
        return;
      }
      el.count.textContent = String(left);
    }, 1000);
  }

  function pause() {
    if (!root) return;
    stopSpeech();
    try { if (listening) recognition.stop(); } catch (error) {}
    root.setAttribute("data-phase", "paused");
    el.menu.classList.remove("pxr-hidden");
    var first = el.menu.querySelector(".pxr-btn");
    if (first) first.focus();
  }

  function resume() {
    if (!root) return;
    el.menu.classList.add("pxr-hidden");
    root.setAttribute("data-phase", "run");
    if (root.getAttribute("data-view") === "stereo") {
      runCountdown(2, function () {});
    }
    setStatus("Room resumed. Tap the screen for controls.");
  }

  function close(fromHistory) {
    if (!root) return;
    stopSpeech();
    clearInterval(countdownTimer);
    try { if (recognition && listening) recognition.stop(); } catch (error) {}
    global.removeEventListener("deviceorientation", onOrientation, true);
    gyro.bound = false;
    if (el.onKey) document.removeEventListener("keydown", el.onKey, true);
    if (padState.frame) {
      try { global.cancelAnimationFrame(padState.frame); } catch (error) {}
      padState.frame = 0;
    }
    if (popHandler) {
      global.removeEventListener("popstate", popHandler);
      popHandler = null;
    }
    soundOff();
    lockLandscape(false);
    exitFullscreen();
    var style = document.getElementById("pxr-style");
    if (style && style.parentNode) style.parentNode.removeChild(style);
    if (root.parentNode) root.parentNode.removeChild(root);
    root = null;
    el = {};
    document.body.style.overflow = savedOverflow;
    var callback = cfg && cfg.onExit;
    cfg = null;
    if (!fromHistory && historyPushed) {
      historyPushed = false;
      try { global.history.back(); } catch (error) {}
    }
    if (typeof callback === "function") {
      try { callback(); } catch (error) {}
    }
  }

  /* Keys and remote controls.
     Cheap headset remotes and TV boxes send keys with an empty or odd
     event.key, so we also read event.keyCode. Every button in the room can
     be used with arrow keys, the OK button and the Back button. */
  var KEY = {
    ESC: [27, 4, 8, 461, 10009],
    SELECT: [13, 23, 32, 66, 160, 232],
    LEFT: [37, 21, 171],
    RIGHT: [39, 22, 173],
    UP: [38, 19, 33],
    DOWN: [40, 20, 34],
    TAB: [9],
    VOICE: [85, 179, 126, 127],
    MENU: [82, 386]
  };

  var KEY_NAMES = {
    Enter: 13, " ": 32, Spacebar: 32, Escape: 27, Esc: 27, Back: 4, GoBack: 4,
    ArrowLeft: 37, Left: 37, ArrowRight: 39, Right: 39,
    ArrowUp: 38, Up: 38, ArrowDown: 40, Down: 40, Tab: 9
  };

  function keyCodeOf(event) {
    var key = event.key || "";
    if (event.keyCode) return event.keyCode;
    if (event.which) return event.which;
    if (KEY_NAMES[key]) return KEY_NAMES[key];
    if (key.length === 1) return key.toUpperCase().charCodeAt(0);
    return 0;
  }

  function keyIn(event, list) {
    var code = keyCodeOf(event);
    return list.indexOf(code) !== -1;
  }

  function visibleButtons() {
    if (!root) return [];
    return Array.prototype.filter.call(root.querySelectorAll("button"), function (button) {
      return !button.disabled && !button.closest(".pxr-hidden") && button.offsetParent !== null;
    });
  }

  function focusStep(direction) {
    var list = visibleButtons();
    if (!list.length) return;
    var at = list.indexOf(document.activeElement);
    var next = at === -1 ? (direction > 0 ? 0 : list.length - 1) : at + direction;
    if (next < 0) next = list.length - 1;
    if (next >= list.length) next = 0;
    list[next].focus();
  }

  /* The OK button of a remote shows the main action of the current screen. */
  function pressMain() {
    if (!root) return;
    var focused = document.activeElement;
    if (focused && focused.tagName === "BUTTON" && root.contains(focused) && focused.offsetParent !== null) {
      focused.click();
      return;
    }
    var list = visibleButtons();
    if (!list.length) return;
    var main = list.filter(function (button) {
      return button.classList.contains("pxr-btn--primary");
    })[0];
    (main || list[0]).click();
  }

  function onKey(event) {
    if (!root) return;
    var goal = event.target && event.target.closest && event.target.closest("input,textarea,select");
    if (goal) return;
    var handled = true;

    if (keyIn(event, KEY.ESC)) {
      if (root.getAttribute("data-phase") === "paused") close();
      else pause();
    } else if (keyIn(event, KEY.SELECT)) {
      pressMain();
    } else if (keyIn(event, KEY.TAB)) {
      focusStep(event.shiftKey ? -1 : 1);
    } else if (keyIn(event, KEY.MENU)) {
      if (root.getAttribute("data-phase") === "paused") resume();
      else pause();
    } else if (keyIn(event, KEY.VOICE)) {
      askVoice();
    } else if (keyIn(event, KEY.LEFT)) {
      if (event.shiftKey) focusStep(-1);
      else { drag.yaw -= event.ctrlKey ? 12 : 5; applyLook(); }
    } else if (keyIn(event, KEY.RIGHT)) {
      if (event.shiftKey) focusStep(1);
      else { drag.yaw += event.ctrlKey ? 12 : 5; applyLook(); }
    } else if (keyIn(event, KEY.UP)) {
      if (event.shiftKey) focusStep(-1);
      else { drag.pitch -= 4; applyLook(); }
    } else if (keyIn(event, KEY.DOWN)) {
      if (event.shiftKey) focusStep(1);
      else { drag.pitch += 4; applyLook(); }
    } else {
      handled = false;
    }

    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /* Some remotes pair as a game pad. Read the pad while the room is open. */
  var padState = { frame: 0, seen: 0, lastPress: 0, lastButton: -1 };

  function pollPads() {
    if (!root) return;
    padState.frame = global.requestAnimationFrame(pollPads);
    var pads = global.navigator && global.navigator.getGamepads ? global.navigator.getGamepads() : [];
    var pad = null;
    for (var i = 0; i < pads.length; i += 1) {
      if (pads[i] && pads[i].connected) { pad = pads[i]; break; }
    }
    if (!pad) return;
    var now = Date.now();
    if (now - padState.lastPress < 110) return;
    var ax = pad.axes[0] || 0;
    var ay = pad.axes[1] || 0;
    var dead = 0.55;
    if (ax < -dead) { drag.yaw -= 4; applyLook(); padState.lastPress = now; }
    else if (ax > dead) { drag.yaw += 4; applyLook(); padState.lastPress = now; }
    else if (ay < -dead) { drag.pitch -= 3; applyLook(); padState.lastPress = now; }
    else if (ay > dead) { drag.pitch += 3; applyLook(); padState.lastPress = now; }
    var pressed = -1;
    for (var b = 0; b < pad.buttons.length; b += 1) {
      var button = pad.buttons[b];
      var down = typeof button === "number" ? button > 0.5 : (button && (button.pressed || button.value > 0.5));
      if (down) { pressed = b; break; }
    }
    if (pressed === -1) return;
    padState.lastPress = now;
    if (padState.lastButton !== pressed) padState.lastButton = pressed;
    /* Standard game pad: 0 A, 1 B, 2 X, 3 Y, 4/5 shoulders, 8 select,
       9 start, 12-15 D-pad. Cheap remotes often use 0 and 1 only. */
    if (pressed === 0 || pressed === 1 || pressed === 2) pressMain();
    else if (pressed === 9) { if (root.getAttribute("data-phase") === "paused") close(); else pause(); }
    else if (pressed === 8) focusStep(1);
    else if (pressed === 3) askVoice();
    else if (pressed === 4) focusStep(-1);
    else if (pressed === 5) focusStep(1);
    else if (pressed === 6) toggleSound();
    else if (pressed === 7) toggleSound();
    else if (pressed === 12) { drag.pitch -= 4; applyLook(); }
    else if (pressed === 13) { drag.pitch += 4; applyLook(); }
    else if (pressed === 14) { drag.yaw -= 4; applyLook(); }
    else if (pressed === 15) { drag.yaw += 4; applyLook(); }
    else if (pressed === 16) { if (root.getAttribute("data-phase") === "paused") close(); else pause(); }
  }

  function bindPointer() {
    root.addEventListener("pointerdown", function (event) {
      if (event.target.closest(".pxr-panel-screen, button, textarea, input, summary, details")) return;
      drag.down = true;
      drag.moved = 0;
      drag.x = event.clientX;
      drag.y = event.clientY;
    });
    root.addEventListener("pointermove", function (event) {
      if (!drag.down) return;
      var dx = event.clientX - drag.x;
      var dy = event.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (drag.moved > 8) {
        drag.yaw += dx * 0.18;
        drag.pitch += dy * 0.18;
        applyLook();
      }
    });
    var end = function (event) {
      if (!drag.down) return;
      drag.down = false;
      if (event && event.target && event.target.closest && event.target.closest("button, textarea, input, summary, details")) return;
      if (drag.moved <= 8 && root) {
        if (root.getAttribute("data-phase") === "run") pause();
        else if (root.getAttribute("data-phase") === "paused") resume();
      }
    };
    root.addEventListener("pointerup", end);
    root.addEventListener("pointercancel", function () {
      drag.down = false;
    });
  }

  function bind() {
    bindPointer();

    root.addEventListener("click", function (event) {
      var target = event.target.closest("[data-pxr]");
      if (target) {
        var command = target.getAttribute("data-pxr");
        if (command === "start") begin();
        else if (command === "exit") close();
        else if (command === "view") setView(root.getAttribute("data-view") === "mono" ? "stereo" : "mono");
        else if (command === "recenter") recenter();
        else if (command === "resume") resume();
        else if (command === "send") sendPrompt();
        else if (command === "sound") toggleSound();
        else if (command === "webxr") startWebXR();
        return;
      }
      var scene = event.target.closest("[data-pxr-scene]");
      if (scene) {
        setScene(scene.getAttribute("data-pxr-scene"));
        return;
      }
      var action = event.target.closest("[data-xr-action]");
      if (action && cfg && typeof cfg.onAction === "function") {
        var id = action.getAttribute("data-xr-action");
        if (id === "voice" || id === "listen") {
          askVoice();
          return;
        }
        try { cfg.onAction(id, api); } catch (error) {}
      }
    });

    if (el.prompt) {
      el.prompt.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          sendPrompt();
        }
      });
    }

    global.addEventListener("gamepadconnected", function (event) {
      if (!root) return;
      var name = event.gamepad && event.gamepad.id ? String(event.gamepad.id).slice(0, 40) : "A game pad";
      toast(name + " is ready. D-pad looks, A presses, Start pauses.");
    });

    el.onKey = onKey;
    document.addEventListener("keydown", onKey, true);
    if (global.requestAnimationFrame && global.navigator && global.navigator.getGamepads) {
      padState.frame = global.requestAnimationFrame(pollPads);
    }

    popHandler = function () {
      if (!root) return;
      historyPushed = false;
      close(true);
    };
    global.addEventListener("popstate", popHandler);
    try {
      global.history.pushState({ praexr: true }, "");
      historyPushed = true;
    } catch (error) {
      historyPushed = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                         */
  /* ------------------------------------------------------------------ */

  api = {
    open: function (options) {
      if (root) close(true);
      cfg = Object.assign({
        mode: "interview",
        brand: "PraeHire",
        badge: "HEADSET MODE",
        title: "Immersive room",
        subtitle: "",
        instructions: "",
        disclaimer: "",
        pauseNote: "",
        initialBoard: "",
        startLabel: "Enter the room",
        stereo: "stereo",
        scene: "",
        hero: "",
        actions: []
      }, options || {});
      if (cfg.stereo === "auto") cfg.stereo = capabilities().gyro ? "stereo" : "mono";
      currentScene = cfg.scene || defaultScene(cfg.mode);

      savedOverflow = document.body.style.overflow;
      build();
      document.body.style.overflow = "hidden";
      setBoard(cfg.initialBoard);
      bind();
      if (el.startBtn) el.startBtn.focus();
      return api;
    },
    close: function () { close(false); },
    pause: pause,
    resume: resume,
    setBoard: setBoard,
    setStatus: setStatus,
    say: say,
    stopSpeech: stopSpeech,
    askVoice: askVoice,
    setView: setView,
    recenter: recenter,
    toast: toast,
    capabilities: capabilities,
    detect: detect,
    presets: presetsFor,
    setScene: setScene,
    scene: function () { return currentScene; },
    setMuted: function (on) { muted = !!on; if (muted) stopSpeech(); return muted; },
    isMuted: function () { return muted; },
    sound: function (on) { if (on) soundOn(); else soundOff(); updateSoundLabel(); return audio.on; },
    startWebXR: startWebXR,
    isOpen: function () { return !!root; }
  };

  global.PraeXR = api;
})(window);
