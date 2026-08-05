"use strict";

import {
  CONFIG,
  getViewConfig
} from "./config.js";

import {
  ReconnectingWebSocketClient
} from "./websocket-client.js";

export class DetectionsView {
  constructor(scanView) {
    this.scanView = scanView;

    this.viewConfig =
      getViewConfig("drowView");

    if (!this.viewConfig?.enabled) {
      throw new Error(
        "DROW3 detection view is not enabled."
      );
    }

    this.canvas =
      document.getElementById(
        "detectionCanvas"
      );

    if (!this.canvas) {
      throw new Error(
        "Missing #detectionCanvas in web/index.html."
      );
    }

    this.context =
      this.canvas.getContext("2d");

    if (!this.context) {
      throw new Error(
        "Could not create a 2D context for #detectionCanvas."
      );
    }

    this.bridgeChip =
      document.getElementById(
        "detectionBridgeChip"
      );

    this.bridgeText =
      document.getElementById(
        "detectionBridgeText"
      );

    this.statusDiv =
      document.getElementById(
        "detectionStatus"
      );

    this.topicDiv =
      document.getElementById(
        "detectionTopic"
      );

    this.frameDiv =
      document.getElementById(
        "detectionFrame"
      );

    this.countDiv =
      document.getElementById(
        "detectionCount"
      );

    this.fpsDiv =
      document.getElementById(
        "detectionFps"
      );

    this.dataAgeDiv =
      document.getElementById(
        "detectionDataAge"
      );
    
    const requiredElements = {
      detectionBridgeChip:
        this.bridgeChip,

      detectionBridgeText:
        this.bridgeText,

      detectionStatus:
        this.statusDiv,

      detectionTopic:
        this.topicDiv,

      detectionFrame:
        this.frameDiv,

      detectionCount:
        this.countDiv,

      detectionFps:
        this.fpsDiv,

      detectionDataAge:
        this.dataAgeDiv
    };

    for (
      const [elementName, element]
      of Object.entries(requiredElements)
    ) {
      if (!element) {
        throw new Error(
          `Missing #${elementName} in web/index.html.`
        );
      }
    }

    this.settings = {
      ...CONFIG.detections.defaults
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
              JSON.parse(event.data);

            if (
              message.type !==
              "person_detections"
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

            this.countDiv.textContent =
              String(
                message.detection_count ??
                0
              );
          } catch (error) {
            console.error(
              "Invalid DROW3 detection message:",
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

    if (this.lastMessageTime === 0) {
      this.setStatus(
        "Waiting for detections",
        "#ffad42"
      );

      this.dataAgeDiv.textContent =
        "—";

      return;
    }

    const ageMs =
      now - this.lastMessageTime;

    this.dataAgeDiv.textContent =
      `${Math.round(ageMs)} ms`;

    if (
      ageMs >
      CONFIG.timing.staleAfterMs
    ) {
      this.setStatus(
        "Detections stale",
        "#ffad42"
      );
    } else {
      this.setStatus(
        "Streaming",
        "#2ee68a"
      );
    }

    if (
      now - this.lastFpsTime >=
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
      this.lastFpsTime = now;
    }
  }

  resize() {
    const rect =
      this.canvas.getBoundingClientRect();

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
          rect.width * pixelRatio
        )
      );

    this.canvas.height =
      Math.max(
        1,
        Math.floor(
          rect.height * pixelRatio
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
      this.settings.backgroundColor;

    this.context.fillRect(
      0,
      0,
      width,
      height
    );

    const centerX = width / 2;
    const centerY = height / 2;

    const pixelsPerMeter =
      Math.min(width, height) /
      (
        this.settings
          .metersPerHalfView * 2
      );

    if (this.settings.gridVisible) {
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
      this.settings
        .scanOverlayVisible
    ) {
      this.drawScanOverlay(
        centerX,
        centerY,
        pixelsPerMeter
      );
    }

    this.drawDetections(
      centerX,
      centerY,
      pixelsPerMeter
    );
  }

  drawGrid(
    width,
    height,
    pixelsPerMeter
  ) {
    const centerX = width / 2;
    const centerY = height / 2;

    this.context.save();

    this.context.strokeStyle =
      "rgba(110, 130, 150, 0.20)";

    this.context.lineWidth = 1;

    const maximumRadius =
      Math.ceil(
        this.settings
          .metersPerHalfView
      );

    for (
      let radius = 1;
      radius <= maximumRadius;
      radius++
    ) {
      this.context.beginPath();

      this.context.arc(
        centerX,
        centerY,
        radius * pixelsPerMeter,
        0,
        Math.PI * 2
      );

      this.context.stroke();
    }

    this.context.strokeStyle =
      "rgba(150, 165, 180, 0.30)";

    this.context.beginPath();
    this.context.moveTo(0, centerY);
    this.context.lineTo(width, centerY);
    this.context.stroke();

    this.context.beginPath();
    this.context.moveTo(centerX, 0);
    this.context.lineTo(centerX, height);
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

    this.context.lineWidth = 1.5;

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

  drawScanOverlay(
    centerX,
    centerY,
    pixelsPerMeter
  ) {
    const scanMessage =
      this.scanView.latestMessage;

    if (
      !scanMessage ||
      !Array.isArray(
        scanMessage.points
      )
    ) {
      return;
    }

    this.context.save();

    this.context.fillStyle =
      this.settings.scanPointColor;

    for (const point of scanMessage.points) {
      const x = Number(point[0]);
      const y = Number(point[1]);

      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      ) {
        continue;
      }

      const screenX =
        centerX -
        (y * pixelsPerMeter);

      const screenY =
        centerY -
        (x * pixelsPerMeter);

      this.context.fillRect(
        screenX - 1.25,
        screenY - 1.25,
        2.5,
        2.5
      );
    }

    this.context.restore();
  }

  drawDetections(
    centerX,
    centerY,
    pixelsPerMeter
  ) {
    if (
      !this.latestMessage ||
      !Array.isArray(
        this.latestMessage.detections
      )
    ) {
      return;
    }

    const radius =
      this.settings
        .markerRadiusPixels;

    this.context.save();

    for (
      let index = 0;
      index <
        this.latestMessage
          .detections.length;
      index++
    ) {
      const detection =
        this.latestMessage
          .detections[index];

      const x =
        Number(detection.x);

      const y =
        Number(detection.y);

      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      ) {
        continue;
      }

      const screenX =
        centerX -
        (y * pixelsPerMeter);

      const screenY =
        centerY -
        (x * pixelsPerMeter);

      this.context.beginPath();

      this.context.arc(
        screenX,
        screenY,
        radius,
        0,
        Math.PI * 2
      );

      this.context.fillStyle =
        this.settings.markerColor;

      this.context.globalAlpha =
        0.72;

      this.context.fill();

      this.context.globalAlpha = 1;

      this.context.strokeStyle =
        this.settings
          .markerOutlineColor;

      this.context.lineWidth = 2;
      this.context.stroke();

      this.context.fillStyle =
        this.settings.labelColor;

      this.context.font =
        "bold 12px monospace";

      this.context.fillText(
        `D${index + 1}`,
        screenX + radius + 4,
        screenY - radius - 2
      );

      this.context.font =
        "10px monospace";

      this.context.fillText(
        `${x.toFixed(2)}, ${y.toFixed(2)} m`,
        screenX + radius + 4,
        screenY + 5
      );
    }

    this.context.restore();
  }

  setMetersPerHalfView(value) {
    this.settings
      .metersPerHalfView =
      Number(value);
  }

  setMarkerRadius(value) {
    this.settings
      .markerRadiusPixels =
      Number(value);
  }

  setMarkerColor(value) {
    this.settings.markerColor =
      value;
  }

  setScanOverlayVisible(value) {
    this.settings
      .scanOverlayVisible =
      Boolean(value);
  }

  setGridVisible(value) {
    this.settings.gridVisible =
      Boolean(value);
  }
}