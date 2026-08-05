"use strict";

import {
  CONFIG,
  getViewConfig
} from "./config.js";

import {
  ReconnectingWebSocketClient
} from "./websocket-client.js";

export class ScanView {
  constructor() {
    this.viewConfig =
      getViewConfig("scanView");

    if (!this.viewConfig?.enabled) {
      throw new Error(
        "Scan view is not enabled."
      );
    }

    this.canvas =
      document.getElementById(
        "scanCanvas"
      );

    this.context =
      this.canvas.getContext("2d");

    this.bridgeChip =
      document.getElementById(
        "scanBridgeChip"
      );

    this.bridgeText =
      document.getElementById(
        "scanBridgeText"
      );

    this.statusDiv =
      document.getElementById(
        "scanStatus"
      );

    this.topicDiv =
      document.getElementById(
        "scanTopic"
      );

    this.frameDiv =
      document.getElementById(
        "scanFrame"
      );

    this.beamCountDiv =
      document.getElementById(
        "scanBeamCount"
      );

    this.pointCountDiv =
      document.getElementById(
        "scanPointCount"
      );

    this.fpsDiv =
      document.getElementById(
        "scanFps"
      );

    this.dataAgeDiv =
      document.getElementById(
        "scanDataAge"
      );

    this.settings = {
      ...CONFIG.laserScan.defaults
    };

    this.latestMessage = null;
    this.lastMessageTime = 0;

    this.frameCounter = 0;
    this.lastFpsTime =
      performance.now();

    this.active = false;

    this.initializeConnection();
    this.initializeStatusTimer();
    this.initializeAnimation();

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

        onOpen: () => {
          this.setChipState(
            this.bridgeChip,
            "ok"
          );

          this.bridgeText.textContent =
            "Connected";

          this.setStatus(
            "Connected",
            "#2ee68a"
          );
        },

        onMessage: event => {
          try {
            const message =
              JSON.parse(
                event.data
              );

            if (
              message.type !==
              "laser_scan"
            ) {
              return;
            }

            this.latestMessage =
              message;

            this.lastMessageTime =
              performance.now();

            this.frameCounter++;

            this.topicDiv.textContent =
              message.topic ?? "—";

            this.frameDiv.textContent =
              message.frame_id || "—";

            this.beamCountDiv.textContent =
              String(
                message.beam_count ??
                0
              );

            this.pointCountDiv.textContent =
              String(
                message
                  .valid_point_count ??
                0
              );
          } catch (error) {
            console.error(
              "Invalid LaserScan message:",
              error
            );
          }
        },

        onError: () => {
          this.setChipState(
            this.bridgeChip,
            "error"
          );

          this.bridgeText.textContent =
            "Error";

          this.setStatus(
            "WebSocket error",
            "#ff5c5c"
          );
        },

        onClose: () => {
          this.setChipState(
            this.bridgeChip,
            "error"
          );

          this.bridgeText.textContent =
            "Offline";

          this.setStatus(
            "Disconnected",
            "#ff5c5c"
          );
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

      if (this.active) {
        this.draw();
      }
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

  setChipState(chip, state) {
    chip.classList.remove(
      "ok",
      "warning",
      "error"
    );

    chip.classList.add(state);
  }

  setStatus(text, color) {
    this.statusDiv.textContent =
      text;

    this.statusDiv.style.color =
      color;
  }

  updateStatus() {
    const now =
      performance.now();

    if (!this.client.isOpen()) {
      this.setStatus(
        "Bridge offline",
        "#ff5c5c"
      );

      this.dataAgeDiv.textContent =
        "—";

      return;
    }

    if (
      this.lastMessageTime === 0
    ) {
      this.setStatus(
        "Waiting for scan",
        "#ffad42"
      );

      this.dataAgeDiv.textContent =
        "—";

      return;
    }

    const ageMs =
      now -
      this.lastMessageTime;

    this.dataAgeDiv.textContent =
      `${Math.round(ageMs)} ms`;

    if (
      ageMs >
      CONFIG.timing.staleAfterMs
    ) {
      this.setStatus(
        "Scan stale",
        "#ffad42"
      );
    } else {
      this.setStatus(
        "Streaming",
        "#2ee68a"
      );
    }

    if (
      now -
      this.lastFpsTime >=
      1000
    ) {
      const elapsedSeconds =
        (
          now -
          this.lastFpsTime
        ) / 1000;

      this.fpsDiv.textContent =
        (
          this.frameCounter /
          elapsedSeconds
        ).toFixed(1);

      this.frameCounter = 0;

      this.lastFpsTime =
        now;
    }
  }

  resize() {
    const rect =
      this.canvas
        .getBoundingClientRect();

    const pixelRatio =
      Math.min(
        window.devicePixelRatio,
        CONFIG.rendering
          .maximumPixelRatio
      );

    this.canvas.width =
      Math.max(
        1,
        Math.floor(
          rect.width *
          pixelRatio
        )
      );

    this.canvas.height =
      Math.max(
        1,
        Math.floor(
          rect.height *
          pixelRatio
        )
      );

    this.context.setTransform(
      pixelRatio,
      0,
      0,
      pixelRatio,
      0,
      0
    );
  }

  draw() {
    const width =
      this.canvas.clientWidth;

    const height =
      this.canvas.clientHeight;

    if (
      width <= 0 ||
      height <= 0
    ) {
      return;
    }

    this.context.clearRect(
      0,
      0,
      width,
      height
    );

    this.context.fillStyle =
      this.settings
        .backgroundColor;

    this.context.fillRect(
      0,
      0,
      width,
      height
    );

    const centerX =
      width / 2;

    const centerY =
      height / 2;

    const pixelsPerMeter =
      Math.min(
        width,
        height
      ) /
      (
        this.settings
          .metersPerHalfView *
        2
      );

    if (
      this.settings.gridVisible
    ) {
      this.drawGrid(
        width,
        height,
        pixelsPerMeter
      );
    }

    this.drawRobotMarker(
      centerX,
      centerY
    );

    if (
      !this.latestMessage ||
      !Array.isArray(
        this.latestMessage.points
      )
    ) {
      return;
    }

    this.context.save();

    this.context.fillStyle =
      this.settings.pointColor;

    const pointSize =
      this.settings
        .pointSizePixels;

    const halfSize =
      pointSize / 2;

    for (
      const point
      of this.latestMessage.points
    ) {
      const x =
        Number(point[0]);

      const y =
        Number(point[1]);

      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      ) {
        continue;
      }

      /*
       * ROS:
       * x = forward
       * y = left
       *
       * Browser:
       * forward = screen up
       * left    = screen left
       */
      const screenX =
        centerX -
        (
          y *
          pixelsPerMeter
        );

      const screenY =
        centerY -
        (
          x *
          pixelsPerMeter
        );

      this.context.fillRect(
        screenX - halfSize,
        screenY - halfSize,
        pointSize,
        pointSize
      );
    }

    this.context.restore();
  }

  drawGrid(
    width,
    height,
    pixelsPerMeter
  ) {
    const centerX =
      width / 2;

    const centerY =
      height / 2;

    this.context.save();

    this.context.strokeStyle =
      "rgba(110, 130, 150, 0.20)";

    this.context.lineWidth = 1;

    const maximumRadiusMeters =
      Math.ceil(
        this.settings
          .metersPerHalfView
      );

    for (
      let radiusMeters = 1;
      radiusMeters <=
        maximumRadiusMeters;
      radiusMeters++
    ) {
      this.context.beginPath();

      this.context.arc(
        centerX,
        centerY,
        radiusMeters *
          pixelsPerMeter,
        0,
        Math.PI * 2
      );

      this.context.stroke();
    }

    this.context.strokeStyle =
      "rgba(150, 165, 180, 0.30)";

    this.context.beginPath();

    this.context.moveTo(
      0,
      centerY
    );

    this.context.lineTo(
      width,
      centerY
    );

    this.context.stroke();

    this.context.beginPath();

    this.context.moveTo(
      centerX,
      0
    );

    this.context.lineTo(
      centerX,
      height
    );

    this.context.stroke();

    this.context.restore();
  }

  drawRobotMarker(
    centerX,
    centerY
  ) {
    this.context.save();

    this.context.fillStyle =
      this.settings.robotColor;

    this.context.strokeStyle =
      "#ffffff";

    this.context.lineWidth =
      1.5;

    this.context.beginPath();

    this.context.moveTo(
      centerX,
      centerY - 12
    );

    this.context.lineTo(
      centerX - 8,
      centerY + 9
    );

    this.context.lineTo(
      centerX + 8,
      centerY + 9
    );

    this.context.closePath();

    this.context.fill();
    this.context.stroke();

    this.context.restore();
  }

  setMetersPerHalfView(value) {
    this.settings
      .metersPerHalfView =
      Number(value);
  }

  setPointSize(value) {
    this.settings
      .pointSizePixels =
      Number(value);
  }

  setPointColor(value) {
    this.settings.pointColor =
      value;
  }

  setGridVisible(value) {
    this.settings.gridVisible =
      Boolean(value);
  }
}