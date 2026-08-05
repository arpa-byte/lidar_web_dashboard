"use strict";

import {
  getViewConfig
} from "./config.js";

import {
  CloudView
} from "./cloud-view.js";

import {
  ScanView
} from "./scan-view.js";

import {
  DetectionsView
} from "./detections-view.js";

import {
  DashboardUI
} from "./ui.js";

function startDashboard() {
  try {
    const cloudView =
      new CloudView();

    const scanView =
      new ScanView();

    const drowConfig =
      getViewConfig("drowView");

    const detectionsView =
      drowConfig?.enabled
        ? new DetectionsView(
            scanView
          )
        : null;

    const dashboardUI =
      new DashboardUI({
        cloudView,
        scanView,
        detectionsView,

        onViewChanged:
          viewId => {
            console.info(
              `Active dashboard view: ${viewId}`
            );
          }
      });

    window.addEventListener(
      "resize",
      () => {
        cloudView.resize();
        scanView.resize();
        detectionsView?.resize();
      }
    );

    window.unitreeDashboard = {
      cloudView,
      scanView,
      detectionsView,
      ui: dashboardUI
    };

    console.info(
      "Unitree perception dashboard started."
    );
  } catch (error) {
    console.error(
      "Dashboard startup failed:",
      error
    );

    document.body.innerHTML = `
      <div style="
        padding: 24px;
        color: #ff5c5c;
        background: #090c10;
        font-family: monospace;
        white-space: pre-wrap;
      ">
        Dashboard startup failed.

        ${String(error)}
      </div>
    `;
  }
}

if (
  document.readyState ===
  "loading"
) {
  document.addEventListener(
    "DOMContentLoaded",
    startDashboard
  );
} else {
  startDashboard();
}