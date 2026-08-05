"use strict";

import {
  CONFIG,
  getViewConfig
} from "./config.js";

import {
  ReconnectingWebSocketClient
} from "./websocket-client.js";

export class CloudView {
  constructor() {
    this.viewConfig =
      getViewConfig("cloudView");

    if (!this.viewConfig?.enabled) {
      throw new Error(
        "Cloud view is not enabled."
      );
    }

    this.container =
      document.getElementById(
        "rendererContainer"
      );

    this.bridgeChip =
      document.getElementById(
        "cloudBridgeChip"
      );

    this.streamChip =
      document.getElementById(
        "cloudStreamChip"
      );

    this.bridgeText =
      document.getElementById(
        "cloudBridgeText"
      );

    this.streamText =
      document.getElementById(
        "cloudStreamText"
      );

    this.pointCountDiv =
      document.getElementById(
        "cloudPointCount"
      );

    this.cloudFpsDiv =
      document.getElementById(
        "cloudFps"
      );

    this.renderFpsDiv =
      document.getElementById(
        "renderFps"
      );

    this.dataAgeDiv =
      document.getElementById(
        "cloudDataAge"
      );

    this.historyCountDiv =
      document.getElementById(
        "historyCount"
      );

    this.colorModeMetric =
      document.getElementById(
        "colorModeMetric"
      );

    this.settings = {
      ...CONFIG.pointCloud.defaults
    };

    this.pendingFrame = null;

    this.lastMessageTime = 0;

    this.cloudFrameCounter = 0;
    this.renderFrameCounter = 0;

    this.lastCloudFpsTime =
      performance.now();

    this.lastRenderFpsTime =
      performance.now();

    this.active = true;

    this.historyFrames = [];

    this.initializeScene();
    this.initializeConnection();
    this.initializeStatusTimer();
    this.initializeAnimation();
  }

  initializeScene() {
    this.scene = new THREE.Scene();

    this.scene.background =
      new THREE.Color(
        this.settings.backgroundColor
      );

    this.camera =
      new THREE.PerspectiveCamera(
        60,
        1,
        0.01,
        1000
      );

    this.renderer =
      new THREE.WebGLRenderer({
        antialias: false,
        powerPreference:
          "high-performance"
      });

    this.renderer.setPixelRatio(
      Math.min(
        window.devicePixelRatio,
        CONFIG.rendering
          .maximumPixelRatio
      )
    );

    this.container.appendChild(
      this.renderer.domElement
    );

    this.controls =
      new THREE.OrbitControls(
        this.camera,
        this.renderer.domElement
      );

    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;

    this.grid =
      new THREE.GridHelper(
        20,
        20
      );

    this.grid.visible =
      this.settings.gridVisible;

    this.scene.add(this.grid);

    this.axes =
      new THREE.AxesHelper(2);

    this.axes.visible =
      this.settings.axesVisible;

    this.scene.add(this.axes);

    this.geometry =
      new THREE.BufferGeometry();

    this.material =
      new THREE.PointsMaterial({
        size:
          this.settings.pointSize,

        color:
          this.settings.solidColor,

        opacity:
          this.settings.opacity,

        transparent:
          this.settings.opacity < 1,

        depthWrite:
          this.settings.opacity >= 1,

        sizeAttenuation:
          this.settings.sizeAttenuation,

        vertexColors: false
      });

    this.pointCloud =
      new THREE.Points(
        this.geometry,
        this.material
      );

    this.pointCloud.frustumCulled =
      false;

    this.scene.add(
      this.pointCloud
    );

    this.historyGroup =
      new THREE.Group();

    this.scene.add(
      this.historyGroup
    );

    this.setCamera(
      CONFIG.pointCloud
        .cameras.default
    );

    this.resize();
  }

  initializeConnection() {
    this.client =
      new ReconnectingWebSocketClient({
        url:
          this.viewConfig
            .source
            .browserEndpoint,

        reconnectDelayMs:
          CONFIG.timing
            .reconnectDelayMs,

        binaryType:
          "arraybuffer",

        onOpen: () => {
          this.setChipState(
            this.bridgeChip,
            "ok"
          );

          this.bridgeText.textContent =
            "Connected";
        },

        onMessage: event => {
          this.pendingFrame =
            event.data;

          this.lastMessageTime =
            performance.now();

          this.cloudFrameCounter++;
        },

        onError: () => {
          this.setChipState(
            this.bridgeChip,
            "error"
          );

          this.bridgeText.textContent =
            "Error";
        },

        onClose: () => {
          this.setChipState(
            this.bridgeChip,
            "error"
          );

          this.bridgeText.textContent =
            "Offline";

          this.setChipState(
            this.streamChip,
            "warning"
          );

          this.streamText.textContent =
            "Waiting";
        }
      });

    this.client.connect();
  }

  initializeStatusTimer() {
    this.statusTimer =
      window.setInterval(
        () => this.updateStatus(),
        250
      );
  }

  initializeAnimation() {
    const animate = () => {
      window.requestAnimationFrame(
        animate
      );

      if (
        this.pendingFrame !== null
      ) {
        const newestFrame =
          this.pendingFrame;

        this.pendingFrame = null;

        this.updatePointCloud(
          new Float32Array(
            newestFrame
          )
        );
      }

      const now =
        performance.now();

      this.updateHistory(now);
      this.updateFps(now);

      this.controls.update();

      /*
       * Continue rendering even when hidden.
       * This keeps state stable during view
       * switching and avoids reinitialization.
       */
      this.renderer.render(
        this.scene,
        this.camera
      );

      this.renderFrameCounter++;
    };

    animate();
  }

  setActive(active) {
    this.active = active;

    if (active) {
      window.requestAnimationFrame(
        () => this.resize()
      );
    }
  }

  resize() {
    const width =
      Math.max(
        this.container.clientWidth,
        1
      );

    const height =
      Math.max(
        this.container.clientHeight,
        1
      );

    this.camera.aspect =
      width / height;

    this.camera
      .updateProjectionMatrix();

    this.renderer.setSize(
      width,
      height,
      false
    );
  }

  setChipState(chip, state) {
    chip.classList.remove(
      "ok",
      "warning",
      "error"
    );

    chip.classList.add(state);
  }

  updateStatus() {
    if (!this.client.isOpen()) {
      this.setChipState(
        this.streamChip,
        "error"
      );

      this.streamText.textContent =
        "Bridge offline";

      this.dataAgeDiv.textContent =
        "—";

      return;
    }

    if (
      this.lastMessageTime === 0
    ) {
      this.setChipState(
        this.streamChip,
        "warning"
      );

      this.streamText.textContent =
        "No LiDAR data";

      this.dataAgeDiv.textContent =
        "—";

      return;
    }

    const ageMs =
      performance.now() -
      this.lastMessageTime;

    this.dataAgeDiv.textContent =
      `${Math.round(ageMs)} ms`;

    if (
      ageMs >
      CONFIG.timing.staleAfterMs
    ) {
      this.setChipState(
        this.streamChip,
        "warning"
      );

      this.streamText.textContent =
        "Stream stale";
    } else {
      this.setChipState(
        this.streamChip,
        "ok"
      );

      this.streamText.textContent =
        "Streaming";
    }
  }

  updateFps(now) {
    if (
      now -
      this.lastCloudFpsTime >=
      1000
    ) {
      const elapsedSeconds =
        (
          now -
          this.lastCloudFpsTime
        ) / 1000;

      this.cloudFpsDiv.textContent =
        (
          this.cloudFrameCounter /
          elapsedSeconds
        ).toFixed(1);

      this.cloudFrameCounter = 0;

      this.lastCloudFpsTime =
        now;
    }

    if (
      now -
      this.lastRenderFpsTime >=
      1000
    ) {
      const elapsedSeconds =
        (
          now -
          this.lastRenderFpsTime
        ) / 1000;

      this.renderFpsDiv.textContent =
        (
          this.renderFrameCounter /
          elapsedSeconds
        ).toFixed(1);

      this.renderFrameCounter = 0;

      this.lastRenderFpsTime =
        now;
    }
  }

  updatePointCloud(floatArray) {
    const requiredLength =
      floatArray.length;

    let positionAttribute =
      this.geometry.getAttribute(
        "position"
      );

    if (
      !positionAttribute ||
      positionAttribute
        .array
        .length !==
        requiredLength
    ) {
      positionAttribute =
        new THREE.BufferAttribute(
          floatArray,
          3
        );

      positionAttribute.setUsage(
        THREE.DynamicDrawUsage
      );

      this.geometry.setAttribute(
        "position",
        positionAttribute
      );
    } else {
      positionAttribute
        .array
        .set(floatArray);

      positionAttribute.needsUpdate =
        true;
    }

    if (
      this.settings.colorMode ===
        "height" ||
      this.settings.colorMode ===
        "distance"
    ) {
      const colorArray =
        this.createColorArray(
          floatArray,
          this.settings.colorMode
        );

      let colorAttribute =
        this.geometry.getAttribute(
          "color"
        );

      if (
        !colorAttribute ||
        colorAttribute
          .array
          .length !==
          colorArray.length
      ) {
        colorAttribute =
          new THREE.BufferAttribute(
            colorArray,
            3
          );

        colorAttribute.setUsage(
          THREE.DynamicDrawUsage
        );

        this.geometry.setAttribute(
          "color",
          colorAttribute
        );
      } else {
        colorAttribute
          .array
          .set(colorArray);

        colorAttribute.needsUpdate =
          true;
      }

      this.material.vertexColors =
        true;
    } else {
      this.material.vertexColors =
        false;

      this.material.color.set(
        this.settings.solidColor
      );
    }

    this.geometry.setDrawRange(
      0,
      requiredLength / 3
    );

    this.material.needsUpdate =
      true;

    this.pointCountDiv.textContent =
      String(requiredLength / 3);

    if (
      this.settings.decaySeconds >
      0
    ) {
      this.addHistoryFrame(
        floatArray
      );
    }
  }

  createColorArray(
    floatArray,
    mode
  ) {
    const colors =
      new Float32Array(
        floatArray.length
      );

    const [
      minimum,
      maximum
    ] =
      this.calculateValueRange(
        floatArray,
        mode
      );

    const span =
      maximum - minimum;

    for (
      let index = 0;
      index < floatArray.length;
      index += 3
    ) {
      const x =
        floatArray[index];

      const y =
        floatArray[index + 1];

      const z =
        floatArray[index + 2];

      const value =
        mode === "height"
          ? y
          : Math.sqrt(
              (x * x) +
              (y * y) +
              (z * z)
            );

      const normalized =
        (value - minimum) /
        span;

      const [r, g, b] =
        this.gradientColor(
          normalized
        );

      colors[index] = r;
      colors[index + 1] = g;
      colors[index + 2] = b;
    }

    return colors;
  }

  calculateValueRange(
    floatArray,
    mode
  ) {
    let minimum = Infinity;
    let maximum = -Infinity;

    for (
      let index = 0;
      index < floatArray.length;
      index += 3
    ) {
      const x =
        floatArray[index];

      const y =
        floatArray[index + 1];

      const z =
        floatArray[index + 2];

      const value =
        mode === "height"
          ? y
          : Math.sqrt(
              (x * x) +
              (y * y) +
              (z * z)
            );

      if (value < minimum) {
        minimum = value;
      }

      if (value > maximum) {
        maximum = value;
      }
    }

    if (
      !Number.isFinite(minimum) ||
      !Number.isFinite(maximum)
    ) {
      return [0, 1];
    }

    if (
      Math.abs(
        maximum - minimum
      ) < 1e-6
    ) {
      maximum =
        minimum + 1;
    }

    return [
      minimum,
      maximum
    ];
  }

  gradientColor(value) {
    const t =
      Math.max(
        0,
        Math.min(1, value)
      );

    if (t < 0.25) {
      const p = t / 0.25;

      return [
        0,
        p,
        1
      ];
    }

    if (t < 0.5) {
      const p =
        (t - 0.25) /
        0.25;

      return [
        0,
        1,
        1 - p
      ];
    }

    if (t < 0.75) {
      const p =
        (t - 0.5) /
        0.25;

      return [
        p,
        1,
        0
      ];
    }

    const p =
      (t - 0.75) /
      0.25;

    return [
      1,
      1 - p,
      0
    ];
  }

  addHistoryFrame(floatArray) {
    const positions =
      new Float32Array(
        floatArray
      );

    const geometry =
      new THREE.BufferGeometry();

    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(
        positions,
        3
      )
    );

    const usesVertexColors =
      this.settings.colorMode ===
        "height" ||
      this.settings.colorMode ===
        "distance";

    if (usesVertexColors) {
      const colors =
        this.createColorArray(
          positions,
          this.settings.colorMode
        );

      geometry.setAttribute(
        "color",
        new THREE.BufferAttribute(
          colors,
          3
        )
      );
    }

    const material =
      new THREE.PointsMaterial({
        size:
          this.settings.pointSize,

        color:
          this.settings.solidColor,

        opacity:
          this.settings.opacity,

        transparent: true,
        depthWrite: false,

        sizeAttenuation:
          this.settings
            .sizeAttenuation,

        vertexColors:
          usesVertexColors
      });

    const points =
      new THREE.Points(
        geometry,
        material
      );

    points.frustumCulled =
      false;

    this.historyGroup.add(
      points
    );

    this.historyFrames.push({
      object: points,
      createdAt:
        performance.now()
    });

    while (
      this.historyFrames.length >
      CONFIG.rendering
        .maximumHistoryFrames
    ) {
      this.removeOldestHistoryFrame();
    }
  }

  removeOldestHistoryFrame() {
    const frame =
      this.historyFrames.shift();

    if (!frame) {
      return;
    }

    this.historyGroup.remove(
      frame.object
    );

    frame.object
      .geometry
      .dispose();

    frame.object
      .material
      .dispose();
  }

  clearHistory() {
    while (
      this.historyFrames.length >
      0
    ) {
      this.removeOldestHistoryFrame();
    }

    this.historyCountDiv.textContent =
      "0";
  }

  updateHistory(now) {
    if (
      this.settings.decaySeconds <=
      0
    ) {
      if (
        this.historyFrames.length >
        0
      ) {
        this.clearHistory();
      }

      return;
    }

    const lifetimeMs =
      this.settings.decaySeconds *
      1000;

    for (
      let index =
        this.historyFrames.length - 1;
      index >= 0;
      index--
    ) {
      const frame =
        this.historyFrames[index];

      const age =
        now - frame.createdAt;

      if (age >= lifetimeMs) {
        this.historyGroup.remove(
          frame.object
        );

        frame.object
          .geometry
          .dispose();

        frame.object
          .material
          .dispose();

        this.historyFrames.splice(
          index,
          1
        );

        continue;
      }

      const remainingFraction =
        1 -
        (age / lifetimeMs);

      frame.object.material.opacity =
        this.settings.opacity *
        remainingFraction;

      frame.object.material.size =
        this.settings.pointSize;

      frame.object
        .material
        .sizeAttenuation =
        this.settings
          .sizeAttenuation;
    }

    this.historyCountDiv.textContent =
      String(
        this.historyFrames.length
      );
  }

  updateMaterialSettings() {
    this.material.size =
      this.settings.pointSize;

    this.material.opacity =
      this.settings.opacity;

    this.material.transparent =
      this.settings.opacity < 1;

    this.material.depthWrite =
      this.settings.opacity >= 1;

    this.material.sizeAttenuation =
      this.settings
        .sizeAttenuation;

    if (
      this.settings.colorMode ===
      "solid"
    ) {
      this.material.vertexColors =
        false;

      this.material.color.set(
        this.settings.solidColor
      );
    }

    this.material.needsUpdate =
      true;

    for (
      const frame
      of this.historyFrames
    ) {
      frame.object.material.size =
        this.settings.pointSize;

      frame.object
        .material
        .sizeAttenuation =
        this.settings
          .sizeAttenuation;

      if (
        this.settings.colorMode ===
        "solid"
      ) {
        frame.object
          .material
          .vertexColors = false;

        frame.object
          .material
          .color
          .set(
            this.settings.solidColor
          );
      }

      frame.object
        .material
        .needsUpdate = true;
    }
  }

  setPointSize(value) {
    this.settings.pointSize =
      Number(value);

    this.updateMaterialSettings();
  }

  setOpacity(value) {
    this.settings.opacity =
      Number(value);

    this.updateMaterialSettings();
  }

  setDecaySeconds(value) {
    this.settings.decaySeconds =
      Number(value);

    if (
      this.settings.decaySeconds ===
      0
    ) {
      this.clearHistory();
    }
  }

  setColorMode(value) {
    this.settings.colorMode =
      value;

    this.colorModeMetric.textContent =
      value.charAt(0).toUpperCase() +
      value.slice(1);

    this.clearHistory();
    this.updateMaterialSettings();
  }

  setSolidColor(value) {
    this.settings.solidColor =
      value;

    this.updateMaterialSettings();
  }

  setSizeAttenuation(value) {
    this.settings.sizeAttenuation =
      Boolean(value);

    this.updateMaterialSettings();
  }

  setGridVisible(value) {
    this.settings.gridVisible =
      Boolean(value);

    this.grid.visible =
      this.settings.gridVisible;
  }

  setAxesVisible(value) {
    this.settings.axesVisible =
      Boolean(value);

    this.axes.visible =
      this.settings.axesVisible;
  }

  setBackgroundColor(value) {
    this.settings.backgroundColor =
      value;

    this.scene.background =
      new THREE.Color(value);
  }

  setCamera(
    position,
    target =
      CONFIG.pointCloud
        .cameras.target
  ) {
    this.camera.position.set(
      position[0],
      position[1],
      position[2]
    );

    this.controls.target.set(
      target[0],
      target[1],
      target[2]
    );

    this.camera.lookAt(
      this.controls.target
    );

    this.controls.update();
  }

  resetCamera() {
    this.setCamera(
      CONFIG.pointCloud
        .cameras.default
    );
  }
}