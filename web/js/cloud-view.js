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
        "Livox cloud view is not enabled."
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

    this.bridgeText =
      document.getElementById(
        "cloudBridgeText"
      );

    this.streamChip =
      document.getElementById(
        "cloudStreamChip"
      );

    this.streamText =
      document.getElementById(
        "cloudStreamText"
      );

    this.pointCountElement =
      document.getElementById(
        "cloudPointCount"
      );

    this.cloudFpsElement =
      document.getElementById(
        "cloudFps"
      );

    this.renderFpsElement =
      document.getElementById(
        "renderFps"
      );

    this.dataAgeElement =
      document.getElementById(
        "cloudDataAge"
      );

    this.historyCountElement =
      document.getElementById(
        "historyCount"
      );

    this.colorModeElement =
      document.getElementById(
        "colorModeMetric"
      );

    const requiredElements = {
      rendererContainer:
        this.container,

      cloudBridgeChip:
        this.bridgeChip,

      cloudBridgeText:
        this.bridgeText,

      cloudStreamChip:
        this.streamChip,

      cloudStreamText:
        this.streamText,

      cloudPointCount:
        this.pointCountElement,

      cloudFps:
        this.cloudFpsElement,

      renderFps:
        this.renderFpsElement,

      cloudDataAge:
        this.dataAgeElement,

      historyCount:
        this.historyCountElement,

      colorModeMetric:
        this.colorModeElement
    };

    for (
      const [elementId, element]
      of Object.entries(requiredElements)
    ) {
      if (!element) {
        throw new Error(
          `Missing #${elementId} in index.html.`
        );
      }
    }

    this.settings = {
      ...CONFIG.pointCloud.defaults
    };

    this.active = false;

    this.pendingFrame = null;
    this.lastMessageTime = 0;

    this.cloudFrameCounter = 0;
    this.renderFrameCounter = 0;

    this.lastCloudFpsTime =
      performance.now();

    this.lastRenderFpsTime =
      performance.now();

    this.historyFrames = [];

    this.initializeScene();
    this.initializeConnection();
    this.initializeStatusTimer();
    this.initializeAnimation();
    this.resize();
  }

  initializeScene() {
    if (
      typeof THREE === "undefined"
    ) {
      throw new Error(
        "Three.js is not loaded."
      );
    }

    if (
      typeof THREE.OrbitControls ===
      "undefined"
    ) {
      throw new Error(
        "Three.js OrbitControls is not loaded."
      );
    }

    this.scene =
      new THREE.Scene();

    this.scene.background =
      new THREE.Color(
        this.settings
          .backgroundColor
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

    this.controls.enableDamping =
      true;

    this.controls.dampingFactor =
      0.08;

    this.grid =
      new THREE.GridHelper(
        20,
        20,
        0x35506a,
        0x25303b
      );

    this.grid.visible =
      this.settings.gridVisible;

    this.scene.add(
      this.grid
    );

    /*
     * Three.js uses Y as the vertical axis in this viewer.
     * Therefore this XZ plane represents corrected ROS Z = 0.
     */
    this.calibrationPlane =
      new THREE.Mesh(
        new THREE.PlaneGeometry(
          20,
          20
        ),
        new THREE.MeshBasicMaterial({
          color: 0x2f7fd3,
          transparent: true,
          opacity: 0.16,
          side: THREE.DoubleSide,
          depthWrite: false
        })
      );

    this.calibrationPlane
      .rotation
      .x =
      -Math.PI / 2;

    /*
     * Move it down very slightly to avoid flickering against GridHelper.
     */
    this.calibrationPlane
      .position
      .y =
      -0.002;

    this.calibrationPlane.visible =
      Boolean(
        CONFIG.mid360
          ?.calibration
          ?.ground_plane_visible
        ?? true
      );

    this.scene.add(
      this.calibrationPlane
    );

    this.axes =
      new THREE.AxesHelper(1);

    this.axes.visible =
      this.settings.axesVisible;

    this.scene.add(
      this.axes
    );

    this.setCamera(
      CONFIG.pointCloud
        .cameras
        .default
    );

    this.updateColorModeMetric();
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
          if (
            !(
              event.data
              instanceof ArrayBuffer
            )
          ) {
            return;
          }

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
        }
      });

    this.client.connect();
  }

  initializeStatusTimer() {
    this.statusTimer =
      window.setInterval(
        () => {
          this.updateStatus();
        },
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

        this.consumeFrame(
          newestFrame
        );
      }

      this.pruneHistory();

      if (!this.active) {
        return;
      }

      const now =
        performance.now();

      this.controls.update();

      this.renderer.render(
        this.scene,
        this.camera
      );

      this.renderFrameCounter++;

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

        this.renderFpsElement
          .textContent =
          (
            this.renderFrameCounter /
            elapsedSeconds
          ).toFixed(1);

        this.renderFrameCounter = 0;
        this.lastRenderFpsTime = now;
      }
    };

    animate();
  }

  consumeFrame(arrayBuffer) {
    const values =
      new Float32Array(
        arrayBuffer
      );

    const usableLength =
      values.length -
      (
        values.length % 3
      );

    if (usableLength === 0) {
      return;
    }

    const positions =
      usableLength ===
      values.length
        ? values
        : values.slice(
            0,
            usableLength
          );

    if (
      Number(
        this.settings
          .decaySeconds
      ) <= 0
    ) {
      this.clearHistory();
    }

    const frame =
      this.createCloudFrame(
        positions
      );

    this.historyFrames.push(
      frame
    );

    this.scene.add(
      frame.points
    );

    this.pointCountElement
      .textContent =
      String(
        positions.length / 3
      );

    this.pruneHistory();
    this.updateHistoryMetric();
  }

  createCloudFrame(positions) {
    const geometry =
      new THREE.BufferGeometry();

    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(
        positions,
        3
      )
    );

    if (
      this.settings.colorMode !==
      "solid"
    ) {
      const colors =
        this.createVertexColors(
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

    geometry.computeBoundingSphere();

    const material =
      this.createMaterial();

    const points =
      new THREE.Points(
        geometry,
        material
      );

    return {
      createdAt:
        performance.now(),

      geometry,
      material,
      points
    };
  }

  createMaterial() {
    const materialOptions = {
      size:
        Number(
          this.settings.pointSize
        ),

      transparent: true,

      opacity:
        Number(
          this.settings.opacity
        ),

      sizeAttenuation:
        Boolean(
          this.settings
            .sizeAttenuation
        ),

      vertexColors:
        this.settings.colorMode !==
        "solid"
    };

    if (
      this.settings.colorMode ===
      "solid"
    ) {
      materialOptions.color =
        new THREE.Color(
          this.settings
            .solidColor
        );
    }

    return new THREE.PointsMaterial(
      materialOptions
    );
  }

  createVertexColors(
    positions,
    colorMode
  ) {
    const colors =
      new Float32Array(
        positions.length
      );

    const color =
      new THREE.Color();

    let minimum = Infinity;
    let maximum = -Infinity;

    const values =
      new Float32Array(
        positions.length / 3
      );

    for (
      let pointIndex = 0;
      pointIndex <
      positions.length / 3;
      pointIndex++
    ) {
      const offset =
        pointIndex * 3;

      const x =
        positions[offset];

      const y =
        positions[offset + 1];

      const z =
        positions[offset + 2];

      let value;

      if (
        colorMode === "height"
      ) {
        value = y;
      } else {
        value =
          Math.sqrt(
            x * x +
            y * y +
            z * z
          );
      }

      values[pointIndex] =
        value;

      minimum =
        Math.min(
          minimum,
          value
        );

      maximum =
        Math.max(
          maximum,
          value
        );
    }

    const range =
      Math.max(
        maximum - minimum,
        0.000001
      );

    for (
      let pointIndex = 0;
      pointIndex <
      values.length;
      pointIndex++
    ) {
      const normalized =
        (
          values[pointIndex] -
          minimum
        ) / range;

      color.setHSL(
        (
          0.66 *
          (
            1 -
            normalized
          )
        ),
        1,
        0.5
      );

      const offset =
        pointIndex * 3;

      colors[offset] =
        color.r;

      colors[offset + 1] =
        color.g;

      colors[offset + 2] =
        color.b;
    }

    return colors;
  }

  pruneHistory() {
    if (
      this.historyFrames.length === 0
    ) {
      this.updateHistoryMetric();
      return;
    }

    const decaySeconds =
      Number(
        this.settings
          .decaySeconds
      );

    const maximumFrames =
      Number(
        CONFIG.rendering
          .maximumHistoryFrames
      );

    const now =
      performance.now();

    while (
      this.historyFrames.length >
      maximumFrames
    ) {
      this.removeOldestFrame();
    }

    if (decaySeconds <= 0) {
      while (
        this.historyFrames.length > 1
      ) {
        this.removeOldestFrame();
      }
    } else {
      const maximumAgeMs =
        decaySeconds * 1000;

      while (
        this.historyFrames.length >
        1 &&
        now -
        this.historyFrames[0]
          .createdAt >
        maximumAgeMs
      ) {
        this.removeOldestFrame();
      }
    }

    this.updateFrameOpacities();
    this.updateHistoryMetric();
  }

  updateFrameOpacities() {
    const frameCount =
      this.historyFrames.length;

    if (frameCount === 0) {
      return;
    }

    const baseOpacity =
      Number(
        this.settings.opacity
      );

    for (
      let index = 0;
      index < frameCount;
      index++
    ) {
      const ageRatio =
        frameCount === 1
          ? 1
          : (
              index + 1
            ) / frameCount;

      const opacity =
        Number(
          this.settings
            .decaySeconds
        ) <= 0
          ? baseOpacity
          : (
              baseOpacity *
              Math.max(
                ageRatio,
                0.1
              )
            );

      this.historyFrames[
        index
      ].material.opacity =
        opacity;

      this.historyFrames[
        index
      ].material.transparent =
        opacity < 1;

      this.historyFrames[
        index
      ].material.needsUpdate =
        true;
    }
  }

  removeOldestFrame() {
    const frame =
      this.historyFrames.shift();

    if (!frame) {
      return;
    }

    this.scene.remove(
      frame.points
    );

    frame.geometry.dispose();
    frame.material.dispose();
  }

  clearHistory() {
    while (
      this.historyFrames.length > 0
    ) {
      this.removeOldestFrame();
    }

    this.updateHistoryMetric();
  }

  rebuildExistingFrames() {
    const savedFrames =
      this.historyFrames.map(
        frame => ({
          createdAt:
            frame.createdAt,

          positions:
            new Float32Array(
              frame.geometry
                .getAttribute(
                  "position"
                )
                .array
            )
        })
      );

    this.clearHistory();

    for (
      const savedFrame
      of savedFrames
    ) {
      const frame =
        this.createCloudFrame(
          savedFrame.positions
        );

      frame.createdAt =
        savedFrame.createdAt;

      this.historyFrames.push(
        frame
      );

      this.scene.add(
        frame.points
      );
    }

    this.updateFrameOpacities();
    this.updateHistoryMetric();
  }

  updateStatus() {
    const now =
      performance.now();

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

      this.cloudFpsElement
        .textContent =
        (
          this.cloudFrameCounter /
          elapsedSeconds
        ).toFixed(1);

      this.cloudFrameCounter = 0;
      this.lastCloudFpsTime = now;
    }

    if (!this.client.isOpen()) {
      this.setChipState(
        this.streamChip,
        "error"
      );

      this.streamText.textContent =
        "Offline";

      this.dataAgeElement.textContent =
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
        "Waiting";

      this.dataAgeElement.textContent =
        "—";

      return;
    }

    const age =
      now -
      this.lastMessageTime;

    this.dataAgeElement.textContent =
      `${Math.round(age)} ms`;

    if (
      age >
      CONFIG.timing
        .staleAfterMs
    ) {
      this.setChipState(
        this.streamChip,
        "warning"
      );

      this.streamText.textContent =
        "Stale";
    } else {
      this.setChipState(
        this.streamChip,
        "ok"
      );

      this.streamText.textContent =
        "Streaming";
    }
  }

  updateHistoryMetric() {
    this.historyCountElement
      .textContent =
      String(
        this.historyFrames.length
      );
  }

  updateColorModeMetric() {
    const labels = {
      solid:
        "Solid",

      height:
        "Height",

      distance:
        "Distance"
    };

    this.colorModeElement
      .textContent =
      labels[
        this.settings.colorMode
      ] ??
      this.settings.colorMode;
  }

  setChipState(
    chip,
    state
  ) {
    chip.classList.remove(
      "ok",
      "warning",
      "error"
    );

    chip.classList.add(
      state
    );
  }

  setActive(active) {
    this.active =
      Boolean(active);

    if (this.active) {
      window.requestAnimationFrame(
        () => {
          this.resize();
        }
      );
    }
  }

  resize() {
    const width =
      this.container.clientWidth;

    const height =
      this.container.clientHeight;

    if (
      width <= 0 ||
      height <= 0
    ) {
      return;
    }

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

  setPointSize(value) {
    this.settings.pointSize =
      Number(value);

    for (
      const frame
      of this.historyFrames
    ) {
      frame.material.size =
        this.settings.pointSize;

      frame.material.needsUpdate =
        true;
    }
  }

  setOpacity(value) {
    this.settings.opacity =
      Number(value);

    this.updateFrameOpacities();
  }

  setDecaySeconds(value) {
    this.settings.decaySeconds =
      Number(value);

    this.pruneHistory();
  }

  setColorMode(value) {
    this.settings.colorMode =
      value;

    this.updateColorModeMetric();
    this.rebuildExistingFrames();
  }

  setSolidColor(value) {
    this.settings.solidColor =
      value;

    if (
      this.settings.colorMode !==
      "solid"
    ) {
      return;
    }

    for (
      const frame
      of this.historyFrames
    ) {
      frame.material.color.set(
        value
      );

      frame.material.needsUpdate =
        true;
    }
  }

  setSizeAttenuation(value) {
    this.settings.sizeAttenuation =
      Boolean(value);

    for (
      const frame
      of this.historyFrames
    ) {
      frame.material
        .sizeAttenuation =
        this.settings
          .sizeAttenuation;

      frame.material.needsUpdate =
        true;
    }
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

    this.scene.background.set(
      value
    );
  }

  setCamera(position) {
    this.camera.position.set(
      ...position
    );

    this.controls.target.set(
      ...CONFIG.pointCloud
        .cameras
        .target
    );

    this.controls.update();
  }

  setCalibrationPlaneVisible(
    visible
  ) {
    if (!this.calibrationPlane) {
      return;
    }

    this.calibrationPlane.visible =
      Boolean(visible);
  }


  resetCamera() {
    this.setCamera(
      CONFIG.pointCloud
        .cameras
        .default
    );
  }
}
