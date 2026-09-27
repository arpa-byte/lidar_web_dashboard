"use strict";

import {
  CONFIG,
  getViewConfig
} from "./config.js";

import {
  ReconnectingWebSocketClient
} from "./websocket-client.js";


export class UtLidarCloudView {
  constructor() {
    this.viewConfig =
      getViewConfig("utlidarView");

    if (!this.viewConfig?.enabled) {
      throw new Error(
        "Unitree chin LiDAR view is not enabled."
      );
    }

    /*
     * The backend keeps source as the default for backward compatibility,
     * while sources contains every selectable Unitree point-cloud stream.
     */
    this.sources =
      Array.isArray(
        this.viewConfig.sources
      ) &&
      this.viewConfig.sources.length > 0
        ? this.viewConfig.sources
        : [
            {
              id: "default",
              label:
                this.viewConfig
                  .source
                  .rosTopic,
              ...this.viewConfig.source
            }
          ];

    this.activeSourceId =
      this.sources[0].id;

    this.client = null;

    this.container =
      document.getElementById(
        "utlidarRendererContainer"
      );

    this.bridgeChip =
      document.getElementById(
        "utlidarBridgeChip"
      );

    this.bridgeText =
      document.getElementById(
        "utlidarBridgeText"
      );

    this.streamChip =
      document.getElementById(
        "utlidarStreamChip"
      );

    this.streamText =
      document.getElementById(
        "utlidarStreamText"
      );

    this.pointCountElement =
      document.getElementById(
        "utlidarPointCount"
      );

    this.cloudFpsElement =
      document.getElementById(
        "utlidarCloudFps"
      );

    this.renderFpsElement =
      document.getElementById(
        "utlidarRenderFps"
      );

    this.dataAgeElement =
      document.getElementById(
        "utlidarDataAge"
      );

    this.topicElement =
      document.getElementById(
        "utlidarTopic"
      );

    this.frameElement =
      document.getElementById(
        "utlidarFrame"
      );

    const requiredElements = {
      utlidarRendererContainer:
        this.container,

      utlidarBridgeChip:
        this.bridgeChip,

      utlidarBridgeText:
        this.bridgeText,

      utlidarStreamChip:
        this.streamChip,

      utlidarStreamText:
        this.streamText,

      utlidarPointCount:
        this.pointCountElement,

      utlidarCloudFps:
        this.cloudFpsElement,

      utlidarRenderFps:
        this.renderFpsElement,

      utlidarDataAge:
        this.dataAgeElement,

      utlidarTopic:
        this.topicElement,

      utlidarFrame:
        this.frameElement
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

    this.active = false;

    this.pendingFrame = null;
    this.lastMessageTime = 0;

    this.cloudFrameCounter = 0;
    this.renderFrameCounter = 0;

    this.lastCloudFpsTime =
      performance.now();

    this.lastRenderFpsTime =
      performance.now();

    /*
     * Keep an independent copy of the point-cloud settings.
     * Changing the Unitree view must not modify Livox settings.
     */
    this.settings = {
      ...CONFIG.pointCloud.defaults
    };

    /*
     * Browser-side history used by the decay control.
     */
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

    this.axes =
      new THREE.AxesHelper(1);

    this.axes.visible =
      this.settings.axesVisible;

    this.scene.add(
      this.axes
    );

    this.topicElement.textContent =
      this.getActiveSource()
        ?.rosTopic ??
      "—";

    this.frameElement.textContent =
      "utlidar_lidar";

    this.setCamera(
      CONFIG.pointCloud
        .cameras
        .default
    );
  }

  initializeConnection() {
    this.connectToSource(
      this.getActiveSource()
    );
  }

  getSources() {
    return [
      ...this.sources
    ];
  }

  getActiveSourceId() {
    return this.activeSourceId;
  }

  getActiveSource() {
    return this.sources.find(
      source =>
        source.id ===
        this.activeSourceId
    ) ?? null;
  }

  setSource(sourceId) {
    const source =
      this.sources.find(
        candidate =>
          candidate.id === sourceId
      );

    if (!source) {
      console.error(
        `Unknown Unitree LiDAR source: ${sourceId}`
      );
      return;
    }

    if (
      source.id ===
      this.activeSourceId
    ) {
      return;
    }

    this.activeSourceId =
      source.id;

    this.connectToSource(
      source
    );
  }

  connectToSource(source) {
    if (
      !source?.browserEndpoint
    ) {
      throw new Error(
        "Unitree LiDAR source has no WebSocket endpoint."
      );
    }

    /*
     * Stop the old source first. ReconnectingWebSocketClient.disconnect()
     * sets its stopped flag, so the old endpoint cannot reconnect later.
     */
    const previousClient =
      this.client;

    this.client = null;

    previousClient?.disconnect();

    this.pendingFrame = null;
    this.lastMessageTime = 0;
    this.cloudFrameCounter = 0;

    this.clearHistory();

    this.pointCountElement.textContent =
      "0";

    this.cloudFpsElement.textContent =
      "0.0";

    this.dataAgeElement.textContent =
      "—";

    this.topicElement.textContent =
      source.rosTopic ??
      "—";

    this.frameElement.textContent =
      "utlidar_lidar";

    this.setChipState(
      this.bridgeChip,
      "warning"
    );

    this.bridgeText.textContent =
      "Connecting";

    this.setChipState(
      this.streamChip,
      "warning"
    );

    this.streamText.textContent =
      "Waiting";

    const client =
      new ReconnectingWebSocketClient({
        url:
          source.browserEndpoint,

        reconnectDelayMs:
          CONFIG.timing
            .reconnectDelayMs,

        binaryType:
          "arraybuffer",

        onOpen: () => {
          if (
            this.client !== client
          ) {
            return;
          }

          this.setChipState(
            this.bridgeChip,
            "ok"
          );

          this.bridgeText.textContent =
            "Connected";
        },

        onMessage: event => {
          if (
            this.client !== client
          ) {
            return;
          }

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
          if (
            this.client !== client
          ) {
            return;
          }

          this.setChipState(
            this.bridgeChip,
            "error"
          );

          this.bridgeText.textContent =
            "Error";
        },

        onClose: () => {
          if (
            this.client !== client
          ) {
            return;
          }

          this.setChipState(
            this.bridgeChip,
            "error"
          );

          this.bridgeText.textContent =
            "Offline";
        }
      });

    this.client =
      client;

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

      /*
       * Expire old cloud frames even when no new frame arrives.
       */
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

    if (
      !this.client ||
      !this.client.isOpen()
    ) {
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

  resetCamera() {
    this.setCamera(
      CONFIG.pointCloud
        .cameras
        .default
    );
  }
}
