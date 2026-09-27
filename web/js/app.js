"use strict";

import {
  getViewConfig
} from "./config.js";

import {
  CloudView
} from "./cloud-view.js";

import {
  UtLidarCloudView
} from "./utlidar-cloud-view.js";

import {
  ScanView
} from "./scan-view.js";

import {
  DetectionsView
} from "./detections-view.js";

import {
  DashboardUI
} from "./ui.js";

import {
  Mid360CalibrationController
} from "./mid360-calibration.js";


function startDashboard() {
  try {
    const cloudConfig =
      getViewConfig(
        "cloudView"
      );

    const utlidarConfig =
      getViewConfig(
        "utlidarView"
      );

    const scanConfig =
      getViewConfig(
        "scanView"
      );

    const detectionConfig =
      getViewConfig(
        "drowView"
      );

    const cloudView =
      cloudConfig?.enabled
        ? new CloudView()
        : null;

    const utlidarView =
      utlidarConfig?.enabled
        ? new UtLidarCloudView()
        : null;

    const scanView =
      scanConfig?.enabled
        ? new ScanView()
        : null;

    const detectionsView =
      detectionConfig?.enabled
        ? new DetectionsView(
            scanView
          )
        : null;

    if (!cloudView) {
      throw new Error(
        "The Livox CloudView is required but was not created."
      );
    }

    if (!utlidarView) {
      throw new Error(
        "The Unitree chin-LiDAR view is enabled but was not created."
      );
    }

    if (!scanView) {
      throw new Error(
        "The LaserScan view is required but was not created."
      );
    }

    const mid360Calibration =
      new Mid360CalibrationController(
        cloudView
      );

    const dashboardUI =
      new DashboardUI({
        cloudView,
        utlidarView,
        scanView,
        detectionsView,

        onViewChanged:
          viewId => {
            mid360Calibration
              .setActive(
                viewId ===
                  "cloudView"
              );

            console.info(
              `Active dashboard view: ${viewId}`
            );
          }
      });

    window.addEventListener(
      "resize",
      () => {
        cloudView.resize();
        utlidarView.resize();
        scanView.resize();
        detectionsView?.resize();
      }
    );

    window.unitreeDashboard = {
      cloudView,
      utlidarView,
      scanView,
      detectionsView,
      mid360Calibration,
      ui:
        dashboardUI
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
