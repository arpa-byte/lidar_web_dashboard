"use strict";

import {
  CONFIG
} from "./config.js";


export class DashboardUI {
  constructor({
    cloudView,
    utlidarView,
    scanView,
    detectionsView = null,
    onViewChanged = null
  }) {
    this.cloudView = cloudView;
    this.utlidarView = utlidarView;
    this.scanView = scanView;
    this.detectionsView = detectionsView;
    this.onViewChanged = onViewChanged;

    /*
     * The sidebar has one shared set of point-cloud controls.
     * This reference determines which 3D LiDAR renderer those
     * controls currently operate on.
     */
    this.activePointCloudView =
      this.cloudView;

    this.activeViewId =
      CONFIG.views.find(
        view => view.enabled
      )?.id ?? null;

    // -----------------------------------------------------------------------
    // Main layout elements
    // -----------------------------------------------------------------------

    this.sidebar =
      document.getElementById(
        "sidebar"
      );

    this.sidebarBackdrop =
      document.getElementById(
        "sidebarBackdrop"
      );

    this.menuButton =
      document.getElementById(
        "menuButton"
      );

    this.viewButtonContainer =
      document.getElementById(
        "viewButtonContainer"
      );

    // -----------------------------------------------------------------------
    // View-specific control panels
    // -----------------------------------------------------------------------

    this.cloudControlsPanel =
      document.getElementById(
        "cloudControlsPanel"
      );

    this.utlidarSourceRow =
      document.getElementById(
        "utlidarSourceRow"
      );

    this.sceneControlsPanel =
      document.getElementById(
        "sceneControlsPanel"
      );

    this.cameraControlsPanel =
      document.getElementById(
        "cameraControlsPanel"
      );

    this.scanControlsPanel =
      document.getElementById(
        "scanControlsPanel"
      );

    this.detectionControlsPanel =
      document.getElementById(
        "detectionControlsPanel"
      );

    // -----------------------------------------------------------------------
    // Initialization
    // -----------------------------------------------------------------------

    this.initializeHeader();
    this.createViewButtons();
    this.initializeMobileSidebar();
    this.initializeCloudControls();
    this.initializeScanControls();
    this.initializeDetectionControls();
    this.initializeFullscreen();
  }

  // =========================================================================
  // Header and stream information
  // =========================================================================

  initializeHeader() {
    document
      .getElementById(
        "dashboardTitle"
      )
      .textContent =
      CONFIG.dashboard.title;

    document
      .getElementById(
        "dashboardSubtitle"
      )
      .textContent =
      CONFIG.dashboard.subtitle;

    document
      .getElementById(
        "hostText"
      )
      .textContent =
      CONFIG.dashboard.host;

    const cloudConfig =
      CONFIG.views.find(
        view =>
          view.id === "cloudView"
      );

    const utlidarConfig =
      CONFIG.views.find(
        view =>
          view.id === "utlidarView"
      );

    const scanConfig =
      CONFIG.views.find(
        view =>
          view.id === "scanView"
      );

    const detectionConfig =
      CONFIG.views.find(
        view =>
          view.id === "drowView"
      );

    const cloudUrlElement =
      document.getElementById(
        "cloudWebSocketUrl"
      );

    const utlidarPointsUrlElement =
      document.getElementById(
        "utlidarPointsWebSocketUrl"
      );

    const utlidarRawUrlElement =
      document.getElementById(
        "utlidarRawWebSocketUrl"
      );

    const scanUrlElement =
      document.getElementById(
        "scanWebSocketUrl"
      );

    const detectionUrlElement =
      document.getElementById(
        "detectionWebSocketUrl"
      );

    if (cloudUrlElement) {
      cloudUrlElement.textContent =
        cloudConfig
          ?.source
          ?.browserEndpoint ??
        "Not configured";
    }

    const utlidarSources =
      utlidarConfig?.sources ?? [];

    const utlidarPointsSource =
      utlidarSources.find(
        source =>
          source.id === "points"
      );

    const utlidarRawSource =
      utlidarSources.find(
        source =>
          source.id === "raw"
      );

    if (utlidarPointsUrlElement) {
      utlidarPointsUrlElement.textContent =
        utlidarPointsSource
          ?.browserEndpoint ??
        utlidarConfig
          ?.source
          ?.browserEndpoint ??
        "Not configured";
    }

    if (utlidarRawUrlElement) {
      utlidarRawUrlElement.textContent =
        utlidarRawSource
          ?.browserEndpoint ??
        "Not configured";
    }


    if (scanUrlElement) {
      scanUrlElement.textContent =
        scanConfig
          ?.source
          ?.browserEndpoint ??
        "Not configured";
    }

    if (detectionUrlElement) {
      detectionUrlElement.textContent =
        detectionConfig
          ?.source
          ?.browserEndpoint ??
        "Not configured";
    }
  }

  // =========================================================================
  // Dynamic view buttons
  // =========================================================================

  createViewButtons() {
    this.viewButtonContainer
      .replaceChildren();

    for (
      const viewConfig
      of CONFIG.views
    ) {
      const button =
        document.createElement(
          "button"
        );

      button.type = "button";
      button.className = "view-button";

      button.dataset.view =
        viewConfig.id;

      button.textContent =
        viewConfig.label;

      button.disabled =
        !viewConfig.enabled;

      if (
        viewConfig.id ===
        this.activeViewId
      ) {
        button.classList.add(
          "active"
        );
      }

      if (viewConfig.enabled) {
        button.title =
          viewConfig
            .source
            ?.rosTopic
          ? (
              "ROS source: " +
              viewConfig
                .source
                .rosTopic
            )
          : "Enabled";
      } else {
        const topic =
          viewConfig
            .source
            ?.rosTopic ??
          "not configured";

        button.title =
          `Disabled · ROS source: ${topic}`;
      }

      button.addEventListener(
        "click",
        () => {
          if (button.disabled) {
            return;
          }

          this.selectView(
            viewConfig.id
          );
        }
      );

      this.viewButtonContainer
        .appendChild(button);
    }

    this.selectView(
      this.activeViewId
    );
  }

  // =========================================================================
  // View switching
  // =========================================================================

  selectView(viewId) {
    if (!viewId) {
      return;
    }

    const viewConfig =
      CONFIG.views.find(
        view =>
          view.id === viewId
      );

    if (!viewConfig?.enabled) {
      return;
    }

    /*
     * Do not activate a configured frontend view if its renderer object
     * was not created successfully.
     */
    if (
      viewId === "drowView" &&
      !this.detectionsView
    ) {
      console.error(
        "DROW3 view is enabled, but DetectionsView is unavailable."
      );

      return;
    }

    this.activeViewId =
      viewId;

    // Highlight the selected sidebar button.
    for (
      const button
      of this
        .viewButtonContainer
        .querySelectorAll(
          ".view-button"
        )
    ) {
      button.classList.toggle(
        "active",
        button.dataset.view ===
          viewId
      );
    }

    // Display only the selected main view.
    for (
      const viewElement
      of document
        .querySelectorAll(
          ".view"
        )
    ) {
      viewElement
        .classList
        .toggle(
          "active",
          viewElement.id ===
            viewId
        );
    }

    const cloudActive =
      viewId === "cloudView";

    const utlidarActive =
      viewId === "utlidarView";

    const scanActive =
      viewId === "scanView";

    const detectionsActive =
      viewId === "drowView";

    const pointCloudActive =
      cloudActive ||
      utlidarActive;

    /*
     * Route the shared point-cloud, scene and camera controls
     * to whichever 3D LiDAR view is currently selected.
     */
    if (cloudActive) {
      this.activePointCloudView =
        this.cloudView;
    } else if (utlidarActive) {
      this.activePointCloudView =
        this.utlidarView;
    }

    this.cloudView.setActive(
      cloudActive
    );

    this.utlidarView.setActive(
      utlidarActive
    );    

    this.scanView.setActive(
      scanActive
    );

    this.detectionsView?.setActive(
      detectionsActive
    );

    // ---------------------------------------------------------------------
    // Show controls belonging to the selected view
    // ---------------------------------------------------------------------

    this.cloudControlsPanel
      ?.classList
      .toggle(
        "hidden",
        !pointCloudActive
      );

    this.utlidarSourceRow
      ?.classList
      .toggle(
        "hidden",
        !utlidarActive
      );

    this.sceneControlsPanel
      ?.classList
      .toggle(
        "hidden",
        !pointCloudActive
      );

    this.cameraControlsPanel
      ?.classList
      .toggle(
        "hidden",
        !pointCloudActive
      );

    this.scanControlsPanel
      ?.classList
      .toggle(
        "hidden",
        !scanActive
      );

    this.detectionControlsPanel
      ?.classList
      .toggle(
        "hidden",
        !detectionsActive
      );

    if (pointCloudActive) {
      this.syncPointCloudControls();
    }

    this.closeSidebar();

    this.onViewChanged?.(
      viewId
    );
  }

  syncPointCloudControls() {
    const view =
      this.activePointCloudView;

    if (!view?.settings) {
      return;
    }

    const settings =
      view.settings;

    const pointSizeInput =
      document.getElementById(
        "pointSize"
      );

    const pointSizeValue =
      document.getElementById(
        "pointSizeValue"
      );

    const opacityInput =
      document.getElementById(
        "opacity"
      );

    const opacityValue =
      document.getElementById(
        "opacityValue"
      );

    const decayInput =
      document.getElementById(
        "decayTime"
      );

    const decayValue =
      document.getElementById(
        "decayValue"
      );

    const colorModeInput =
      document.getElementById(
        "colorMode"
      );

    const solidColorInput =
      document.getElementById(
        "solidColor"
      );

    const solidColorRow =
      document.getElementById(
        "solidColorRow"
      );

    const sizeAttenuationInput =
      document.getElementById(
        "sizeAttenuation"
      );

    const gridVisibleInput =
      document.getElementById(
        "gridVisible"
      );

    const axesVisibleInput =
      document.getElementById(
        "axesVisible"
      );

    const backgroundColorInput =
      document.getElementById(
        "backgroundColor"
      );

    const controlsTitle =
      document.getElementById(
        "pointCloudControlsTitle"
      );

    const utlidarSourceSelect =
      document.getElementById(
        "utlidarSource"
      );

    if (
      this.activeViewId ===
      "utlidarView" &&
      utlidarSourceSelect
    ) {
      utlidarSourceSelect.value =
        this.utlidarView
          .getActiveSourceId();
    }

    pointSizeInput.value =
      String(
        settings.pointSize
      );

    pointSizeValue.textContent =
      Number(
        settings.pointSize
      ).toFixed(3);

    opacityInput.value =
      String(
        settings.opacity
      );

    opacityValue.textContent =
      Number(
        settings.opacity
      ).toFixed(2);

    decayInput.value =
      String(
        settings.decaySeconds
      );

    decayValue.textContent =
      `${
        Number(
          settings.decaySeconds
        ).toFixed(1)
      } s`;

    colorModeInput.value =
      settings.colorMode;

    solidColorInput.value =
      settings.solidColor;

    solidColorRow
      .classList
      .toggle(
        "hidden",
        settings.colorMode !==
          "solid"
      );

    sizeAttenuationInput.checked =
      settings.sizeAttenuation;

    gridVisibleInput.checked =
      settings.gridVisible;

    axesVisibleInput.checked =
      settings.axesVisible;

    backgroundColorInput.value =
      settings.backgroundColor;

    if (controlsTitle) {
      controlsTitle.textContent =
        this.activeViewId ===
        "utlidarView"
          ? "Point cloud — Unitree Chin LiDAR"
          : "Point cloud — Livox MID360";
    }
  }

  // =========================================================================
  // Mobile sidebar
  // =========================================================================

  initializeMobileSidebar() {
    this.menuButton
      ?.addEventListener(
        "click",
        () => {
          if (
            this.sidebar
              ?.classList
              .contains("open")
          ) {
            this.closeSidebar();
          } else {
            this.openSidebar();
          }
        }
      );

    this.sidebarBackdrop
      ?.addEventListener(
        "click",
        () => {
          this.closeSidebar();
        }
      );
  }

  openSidebar() {
    this.sidebar
      ?.classList
      .add("open");

    this.sidebarBackdrop
      ?.classList
      .add("visible");
  }

  closeSidebar() {
    this.sidebar
      ?.classList
      .remove("open");

    this.sidebarBackdrop
      ?.classList
      .remove("visible");
  }

  // =========================================================================
  // Point-cloud controls
  // =========================================================================

  initializeCloudControls() {
    const utlidarSourceSelect =
      document.getElementById(
        "utlidarSource"
      );

    const pointSizeInput =
      document.getElementById(
        "pointSize"
      );

    const pointSizeValue =
      document.getElementById(
        "pointSizeValue"
      );

    const opacityInput =
      document.getElementById(
        "opacity"
      );

    const opacityValue =
      document.getElementById(
        "opacityValue"
      );

    const decayInput =
      document.getElementById(
        "decayTime"
      );

    const decayValue =
      document.getElementById(
        "decayValue"
      );

    const colorModeInput =
      document.getElementById(
        "colorMode"
      );

    const solidColorInput =
      document.getElementById(
        "solidColor"
      );

    const solidColorRow =
      document.getElementById(
        "solidColorRow"
      );

    const sizeAttenuationInput =
      document.getElementById(
        "sizeAttenuation"
      );

    const gridVisibleInput =
      document.getElementById(
        "gridVisible"
      );

    const axesVisibleInput =
      document.getElementById(
        "axesVisible"
      );

    const backgroundColorInput =
      document.getElementById(
        "backgroundColor"
      );

    if (utlidarSourceSelect) {
      utlidarSourceSelect
        .replaceChildren();

      for (
        const source
        of this.utlidarView
          .getSources()
      ) {
        const option =
          document.createElement(
            "option"
          );

        option.value =
          source.id;

        option.textContent =
          source.label ??
          source.rosTopic ??
          source.id;

        utlidarSourceSelect
          .appendChild(option);
      }

      utlidarSourceSelect.value =
        this.utlidarView
          .getActiveSourceId();

      utlidarSourceSelect
        .addEventListener(
          "change",
          () => {
            this.utlidarView
              .setSource(
                utlidarSourceSelect
                  .value
              );
          }
        );
    }

    const defaults =
      CONFIG.pointCloud.defaults;

    pointSizeInput.value =
      String(
        defaults.pointSize
      );

    opacityInput.value =
      String(
        defaults.opacity
      );

    decayInput.value =
      String(
        defaults.decaySeconds
      );

    colorModeInput.value =
      defaults.colorMode;

    solidColorInput.value =
      defaults.solidColor;

    sizeAttenuationInput.checked =
      defaults.sizeAttenuation;

    gridVisibleInput.checked =
      defaults.gridVisible;

    axesVisibleInput.checked =
      defaults.axesVisible;

    backgroundColorInput.value =
      defaults.backgroundColor;

    pointSizeValue.textContent =
      Number(
        defaults.pointSize
      ).toFixed(3);

    opacityValue.textContent =
      Number(
        defaults.opacity
      ).toFixed(2);

    decayValue.textContent =
      `${
        Number(
          defaults.decaySeconds
        ).toFixed(1)
      } s`;

    solidColorRow.classList.toggle(
      "hidden",
      defaults.colorMode !==
        "solid"
    );

    pointSizeInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            pointSizeInput.value
          );

        pointSizeValue.textContent =
          value.toFixed(3);

        this.activePointCloudView
          ?.setPointSize(value);
      }
    );

    opacityInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            opacityInput.value
          );

        opacityValue.textContent =
          value.toFixed(2);

        this.activePointCloudView
          ?.setOpacity(value);
      }
    );

    decayInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            decayInput.value
          );

        decayValue.textContent =
          `${value.toFixed(1)} s`;

        this.activePointCloudView
          ?.setDecaySeconds(
            value
          );
      }
    );

    colorModeInput.addEventListener(
      "change",
      () => {
        const value =
          colorModeInput.value;

        solidColorRow
          .classList
          .toggle(
            "hidden",
            value !== "solid"
          );

        this.activePointCloudView
          ?.setColorMode(value);
      }
    );

    solidColorInput.addEventListener(
      "input",
      () => {
        this.activePointCloudView
          ?.setSolidColor(
            solidColorInput.value
          );
      }
    );

    sizeAttenuationInput.addEventListener(
      "change",
      () => {
        this.activePointCloudView
          ?.setSizeAttenuation(
            sizeAttenuationInput
              .checked
          );
      }
    );

    gridVisibleInput.addEventListener(
      "change",
      () => {
        this.activePointCloudView
          ?.setGridVisible(
            gridVisibleInput
              .checked
          );
      }
    );

    axesVisibleInput.addEventListener(
      "change",
      () => {
        this.activePointCloudView
          ?.setAxesVisible(
            axesVisibleInput
              .checked
          );
      }
    );

    backgroundColorInput.addEventListener(
      "input",
      () => {
        this.activePointCloudView
          ?.setBackgroundColor(
            backgroundColorInput
              .value
          );
      }
    );

    document
      .getElementById(
        "camera3D"
      )
      .addEventListener(
        "click",
        () => {
          this.activePointCloudView
            ?.setCamera(
              CONFIG
                .pointCloud
                .cameras
                .default
            );
        }
      );

    document
      .getElementById(
        "cameraTop"
      )
      .addEventListener(
        "click",
        () => {
          this.activePointCloudView
            ?.setCamera(
              CONFIG
                .pointCloud
                .cameras
                .top
            );
        }
      );

    document
      .getElementById(
        "cameraFront"
      )
      .addEventListener(
        "click",
        () => {
          this.activePointCloudView
            ?.setCamera(
              CONFIG
                .pointCloud
                .cameras
                .front
            );
        }
      );

    document
      .getElementById(
        "cameraSide"
      )
      .addEventListener(
        "click",
        () => {
          this.activePointCloudView
            ?.setCamera(
              CONFIG
                .pointCloud
                .cameras
                .side
            );
        }
      );

    document
      .getElementById(
        "resetCamera"
      )
      .addEventListener(
        "click",
        () => {
          this.activePointCloudView
            .resetCamera();
        }
      );
  }

  // =========================================================================
  // LaserScan controls
  // =========================================================================

  initializeScanControls() {
    const rangeInput =
      document.getElementById(
        "scanRange"
      );

    const rangeValue =
      document.getElementById(
        "scanRangeValue"
      );

    const pointSizeInput =
      document.getElementById(
        "scanPointSize"
      );

    const pointSizeValue =
      document.getElementById(
        "scanPointSizeValue"
      );

    const colorInput =
      document.getElementById(
        "scanColor"
      );

    const gridInput =
      document.getElementById(
        "scanGridVisible"
      );

    const defaults =
      CONFIG.laserScan.defaults;

    rangeInput.value =
      String(
        defaults
          .metersPerHalfView
      );

    pointSizeInput.value =
      String(
        defaults
          .pointSizePixels
      );

    colorInput.value =
      defaults.pointColor;

    gridInput.checked =
      defaults.gridVisible;

    rangeValue.textContent =
      `${
        defaults
          .metersPerHalfView
      } m`;

    pointSizeValue.textContent =
      `${
        defaults
          .pointSizePixels
      } px`;

    rangeInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            rangeInput.value
          );

        rangeValue.textContent =
          `${value} m`;

        this.scanView
          .setMetersPerHalfView(
            value
          );
      }
    );

    pointSizeInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            pointSizeInput.value
          );

        pointSizeValue.textContent =
          `${value} px`;

        this.scanView
          .setPointSize(value);
      }
    );

    colorInput.addEventListener(
      "input",
      () => {
        this.scanView
          .setPointColor(
            colorInput.value
          );
      }
    );

    gridInput.addEventListener(
      "change",
      () => {
        this.scanView
          .setGridVisible(
            gridInput.checked
          );
      }
    );
  }

  // =========================================================================
  // DROW3 detection controls
  // =========================================================================

  initializeDetectionControls() {
    /*
     * The DROW3 view can remain disabled in the configuration. In that case
     * app.js will not create a DetectionsView instance.
     */
    if (!this.detectionsView) {
      this.detectionControlsPanel
        ?.classList
        .add("hidden");

      return;
    }

    const rangeInput =
      document.getElementById(
        "detectionRange"
      );

    const rangeValue =
      document.getElementById(
        "detectionRangeValue"
      );

    const radiusInput =
      document.getElementById(
        "detectionRadius"
      );

    const radiusValue =
      document.getElementById(
        "detectionRadiusValue"
      );

    const colorInput =
      document.getElementById(
        "detectionColor"
      );

    const scanOverlayInput =
      document.getElementById(
        "detectionScanOverlay"
      );

    const gridInput =
      document.getElementById(
        "detectionGridVisible"
      );

    if (
      !rangeInput ||
      !rangeValue ||
      !radiusInput ||
      !radiusValue ||
      !colorInput ||
      !scanOverlayInput ||
      !gridInput
    ) {
      throw new Error(
        "One or more DROW3 control elements are missing from index.html."
      );
    }

    const defaults =
      CONFIG.detections.defaults;

    rangeInput.value =
      String(
        defaults
          .metersPerHalfView
      );

    radiusInput.value =
      String(
        defaults
          .markerRadiusPixels
      );

    colorInput.value =
      defaults.markerColor;

    scanOverlayInput.checked =
      defaults.scanOverlayVisible;

    gridInput.checked =
      defaults.gridVisible;

    rangeValue.textContent =
      `${
        defaults
          .metersPerHalfView
      } m`;

    radiusValue.textContent =
      `${
        defaults
          .markerRadiusPixels
      } px`;

    rangeInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            rangeInput.value
          );

        rangeValue.textContent =
          `${value} m`;

        this.detectionsView
          .setMetersPerHalfView(
            value
          );
      }
    );

    radiusInput.addEventListener(
      "input",
      () => {
        const value =
          Number(
            radiusInput.value
          );

        radiusValue.textContent =
          `${value} px`;

        this.detectionsView
          .setMarkerRadius(
            value
          );
      }
    );

    colorInput.addEventListener(
      "input",
      () => {
        this.detectionsView
          .setMarkerColor(
            colorInput.value
          );
      }
    );

    scanOverlayInput.addEventListener(
      "change",
      () => {
        this.detectionsView
          .setScanOverlayVisible(
            scanOverlayInput.checked
          );
      }
    );

    gridInput.addEventListener(
      "change",
      () => {
        this.detectionsView
          .setGridVisible(
            gridInput.checked
          );
      }
    );
  }

  // =========================================================================
  // Full-screen control
  // =========================================================================

  initializeFullscreen() {
    document
      .getElementById(
        "fullscreenButton"
      )
      .addEventListener(
        "click",
        async () => {
          try {
            if (
              !document
                .fullscreenElement
            ) {
              await document
                .documentElement
                .requestFullscreen();
            } else {
              await document
                .exitFullscreen();
            }
          } catch (error) {
            console.error(
              "Fullscreen failed:",
              error
            );
          }
        }
      );
  }
}