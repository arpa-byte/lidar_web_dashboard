"use strict";

import {
  CONFIG
} from "./config.js";


export class Mid360CalibrationController {
  constructor(cloudView) {
    this.cloudView =
      cloudView;
    this.panel =
      document.getElementById(
        "mid360CalibrationPanel"
      );

    this.chip =
      document.getElementById(
        "mid360ImuChip"
      );

    this.chipText =
      document.getElementById(
        "mid360ImuChipText"
      );

    this.statusElement =
      document.getElementById(
        "mid360CalibrationStatus"
      );

    this.exportElement =
      document.getElementById(
        "mid360CalibrationExport"
      );

    this.copyButton =
      document.getElementById(
        "mid360CopyCalibrationButton"
      );

    this.inputs = {
      roll_deg:
        document.getElementById(
          "mid360Roll"
        ),

      pitch_deg:
        document.getElementById(
          "mid360Pitch"
        ),

      yaw_deg:
        document.getElementById(
          "mid360Yaw"
        ),

      raw_view_enabled:
        document.getElementById(
          "mid360RawViewEnabled"
        ),

      ground_plane_visible:
        document.getElementById(
          "mid360GroundPlaneVisible"
        ),

      hide_below_ground:
        document.getElementById(
          "mid360HideBelowGround"
        ),

      slice_enabled:
        document.getElementById(
          "mid360SliceEnabled"
        ),

      slice_min_z_m:
        document.getElementById(
          "mid360SliceMinimum"
        ),

      slice_max_z_m:
        document.getElementById(
          "mid360SliceMaximum"
        )
    };

    this.valueElements = {
      roll_deg:
        document.getElementById(
          "mid360RollValue"
        ),

      pitch_deg:
        document.getElementById(
          "mid360PitchValue"
        ),

      yaw_deg:
        document.getElementById(
          "mid360YawValue"
        ),

      slice_min_z_m:
        document.getElementById(
          "mid360SliceMinimumValue"
        ),

      slice_max_z_m:
        document.getElementById(
          "mid360SliceMaximumValue"
        )
    };

    this.imuElements = {
      roll:
        document.getElementById(
          "mid360ImuRoll"
        ),

      pitch:
        document.getElementById(
          "mid360ImuPitch"
        ),

      yaw:
        document.getElementById(
          "mid360ImuYaw"
        ),

      source:
        document.getElementById(
          "mid360ImuSource"
        ),

      gyro:
        document.getElementById(
          "mid360ImuGyro"
        ),

      acceleration:
        document.getElementById(
          "mid360ImuAcceleration"
        )
    };

    this.useImuButton =
      document.getElementById(
        "mid360UseImuButton"
      );

    this.resetButton =
      document.getElementById(
        "mid360ResetButton"
      );

    this.configuration =
      CONFIG.mid360;

    if (
      !this.panel
      || !this.configuration
    ) {
      this.panel?.classList.add(
        "hidden"
      );

      return;
    }

    this.defaults = {
      ...this.configuration
        .calibration
    };

    this.settings = {
      ...this.defaults
    };

    this.appliedSettings = {
      ...this.settings
    };

    this.latestImu = null;
    this.updateTimer = null;
    this.imuRequestActive = false;

    this.initializeControls();
    this.writeControls();
    this.pollImu();

    this.imuTimer =
      window.setInterval(
        () => {
          this.pollImu();
        },
        200
      );
  }

  initializeControls() {
    const numericFields = [
      "roll_deg",
      "pitch_deg",
      "yaw_deg",
      "slice_min_z_m",
      "slice_max_z_m"
    ];

    for (
      const fieldName
      of numericFields
    ) {
      this.inputs[
        fieldName
      ]?.addEventListener(
        "input",
        () => {
          this.settings[
            fieldName
          ] = Number(
            this.inputs[
              fieldName
            ].value
          );

          this.writeValues();
          this.scheduleUpdate();
        }
      );
    }

    this.inputs
      .raw_view_enabled
      ?.addEventListener(
        "change",
        () => {
          this.settings
            .raw_view_enabled =
            this.inputs
              .raw_view_enabled
              .checked;

          this.scheduleUpdate();
        }
      );

    this.inputs
      .ground_plane_visible
      ?.addEventListener(
        "change",
        () => {
          this.settings
            .ground_plane_visible =
            this.inputs
              .ground_plane_visible
              .checked;

          this.cloudView
            ?.setCalibrationPlaneVisible(
              this.settings
                .ground_plane_visible
            );

          this.scheduleUpdate();
        }
      );

    this.inputs
      .hide_below_ground
      ?.addEventListener(
        "change",
        () => {
          this.settings
            .hide_below_ground =
            this.inputs
              .hide_below_ground
              .checked;

          this.scheduleUpdate();
        }
      );


    this.inputs
      .slice_enabled
      ?.addEventListener(
        "change",
        () => {
          this.settings
            .slice_enabled =
            this.inputs
              .slice_enabled
              .checked;

          this.scheduleUpdate();
        }
      );

    this.useImuButton
      ?.addEventListener(
        "click",
        () => {
          this.seedFromImu();
        }
      );

    this.copyButton
      ?.addEventListener(
        "click",
        () => {
          this.copyCalibrationExport();
        }
      );


    this.resetButton
      ?.addEventListener(
        "click",
        () => {
          this.settings = {
            ...this.defaults,
            roll_deg: 0.0,
            pitch_deg: 0.0,
            yaw_deg: 0.0,
            raw_view_enabled: false,
            ground_plane_visible: true,
            hide_below_ground: false,
            slice_enabled: false
          };

          this.writeControls();
          this.scheduleUpdate();
        }
      );
  }

  writeControls() {
    this.inputs.roll_deg.value =
      String(
        this.settings.roll_deg
      );

    this.inputs.pitch_deg.value =
      String(
        this.settings.pitch_deg
      );

    this.inputs.yaw_deg.value =
      String(
        this.settings.yaw_deg
      );

    this.inputs.raw_view_enabled.checked =
      Boolean(
        this.settings
          .raw_view_enabled
      );

    this.inputs.ground_plane_visible.checked =
      Boolean(
        this.settings
          .ground_plane_visible
      );

    this.inputs.hide_below_ground.checked =
      Boolean(
        this.settings
          .hide_below_ground
      );

    this.cloudView
      ?.setCalibrationPlaneVisible(
        this.settings
          .ground_plane_visible
      );

    this.inputs.slice_enabled.checked =
      Boolean(
        this.settings
          .slice_enabled
      );

    this.inputs.slice_min_z_m.value =
      String(
        this.settings
          .slice_min_z_m
      );

    this.inputs.slice_max_z_m.value =
      String(
        this.settings
          .slice_max_z_m
      );

    this.writeValues();
  }

  writeValues() {
    this.valueElements
      .roll_deg
      .textContent =
      `${
        Number(
          this.settings.roll_deg
        ).toFixed(1)
      }°`;

    this.valueElements
      .pitch_deg
      .textContent =
      `${
        Number(
          this.settings.pitch_deg
        ).toFixed(1)
      }°`;

    this.valueElements
      .yaw_deg
      .textContent =
      `${
        Number(
          this.settings.yaw_deg
        ).toFixed(1)
      }°`;

    this.valueElements
      .slice_min_z_m
      .textContent =
      `${
        Number(
          this.settings.slice_min_z_m
        ).toFixed(2)
      } m`;

    this.valueElements
      .slice_max_z_m
      .textContent =
      `${
        Number(
          this.settings.slice_max_z_m
        ).toFixed(2)
      } m`;

    this.writeCalibrationExport();
  }

  buildCalibrationExport() {
    const settings =
      this.appliedSettings;

    return [
      "mid360_calibration:",
      `  roll_deg: ${Number(settings.roll_deg).toFixed(1)}`,
      `  pitch_deg: ${Number(settings.pitch_deg).toFixed(1)}`,
      `  yaw_deg: ${Number(settings.yaw_deg).toFixed(1)}`,
      `  slice_enabled: ${Boolean(settings.slice_enabled)}`,
      `  slice_min_z_m: ${Number(settings.slice_min_z_m).toFixed(2)}`,
      `  slice_max_z_m: ${Number(settings.slice_max_z_m).toFixed(2)}`
    ].join("\n");
  }

  writeCalibrationExport() {
    if (!this.exportElement) {
      return;
    }

    this.exportElement.value =
      this.buildCalibrationExport();
  }

  async copyCalibrationExport() {
    const text =
      this.buildCalibrationExport();

    this.writeCalibrationExport();

    let copied = false;

    try {
      await navigator.clipboard.writeText(
        text
      );

      copied = true;
    } catch (error) {
      if (this.exportElement) {
        this.exportElement.focus();
        this.exportElement.select();

        copied =
          document.execCommand(
            "copy"
          );
      }
    }

    this.statusElement.textContent =
      copied
        ? "Applied calibration YAML copied."
        : "Copy failed. Select the YAML block manually.";
  }

  scheduleUpdate() {
    window.clearTimeout(
      this.updateTimer
    );

    this.updateTimer =
      window.setTimeout(
        () => {
          this.pushCalibration();
        },
        100
      );
  }

  async pushCalibration() {
    if (
      this.settings.slice_min_z_m
      >= this.settings.slice_max_z_m
    ) {
      this.statusElement.textContent =
        "Bottom Z must be smaller than top Z.";

      return;
    }

    this.statusElement.textContent =
      "Applying…";

    try {
      const response = await fetch(
        this.configuration
          .calibrationEndpoint,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            "Content-Type":
              "application/json"
          },
          body: JSON.stringify(
            this.settings
          )
        }
      );

      if (!response.ok) {
        throw new Error(
          await response.text()
        );
      }

      const result =
        await response.json();

      this.settings = {
        ...this.settings,
        ...result.calibration
      };

      this.appliedSettings = {
        ...this.settings
      };

      this.writeControls();

      this.cloudView
        ?.clearHistory();

      this.statusElement.textContent =
        this.settings
          .raw_view_enabled
          ? "Raw MID-360 view active"
          : "Corrected MID-360 view active";
    } catch (error) {
      this.statusElement.textContent =
        `Calibration error: ${String(error)}`;
    }
  }

  seedFromImu() {
    const orientation =
      this.latestImu
        ?.orientation;

    if (
      !orientation
      || !Number.isFinite(
        orientation.roll_deg
      )
      || !Number.isFinite(
        orientation.pitch_deg
      )
    ) {
      this.statusElement.textContent =
        "No usable IMU roll/pitch sample.";

      return;
    }

    /*
     * The point-cloud correction is the opposite of the measured
     * physical tilt. This is a starting point; tune visually afterward.
     */
    this.settings.roll_deg =
      -orientation.roll_deg;

    this.settings.pitch_deg =
      -orientation.pitch_deg;

    this.writeControls();
    this.scheduleUpdate();
  }

  async pollImu() {
    if (this.imuRequestActive) {
      return;
    }

    this.imuRequestActive = true;

    try {
      const response = await fetch(
        this.configuration
          .statusEndpoint,
        {
          cache: "no-store"
        }
      );

      if (!response.ok) {
        throw new Error(
          `Status request returned ${response.status}`
        );
      }

      const status =
        await response.json();

      const imuStatus =
        status.imu;

      if (
        !imuStatus
        || !imuStatus.sample
      ) {
        this.setImuState(
          "warning",
          "Waiting"
        );

        return;
      }

      this.latestImu =
        imuStatus.sample;

      this.renderImu(
        this.latestImu
      );

      if (
        imuStatus.dataAgeMs !== null
        && imuStatus.dataAgeMs
          > CONFIG.timing.staleAfterMs
      ) {
        this.setImuState(
          "warning",
          "Stale"
        );
      } else {
        this.setImuState(
          "ok",
          "Streaming"
        );
      }
    } catch (error) {
      this.setImuState(
        "error",
        "Offline"
      );
    } finally {
      this.imuRequestActive = false;
    }
  }

  renderImu(sample) {
    const orientation =
      sample.orientation;

    const gyro =
      sample.angular_velocity_rad_s;

    const acceleration =
      sample.linear_acceleration_m_s2;

    this.imuElements.roll.textContent =
      this.formatAngle(
        orientation.roll_deg
      );

    this.imuElements.pitch.textContent =
      this.formatAngle(
        orientation.pitch_deg
      );

    this.imuElements.yaw.textContent =
      this.formatAngle(
        orientation.yaw_deg
      );

    this.imuElements.source.textContent =
      orientation.source;

    this.imuElements.gyro.textContent =
      this.formatVector(
        gyro,
        3
      );

    this.imuElements
      .acceleration
      .textContent =
      this.formatVector(
        acceleration,
        2
      );
  }

  formatAngle(value) {
    return Number.isFinite(value)
      ? `${value.toFixed(2)}°`
      : "Unavailable";
  }

  formatVector(vector, digits) {
    if (!vector) {
      return "—";
    }

    return [
      vector.x,
      vector.y,
      vector.z
    ]
      .map(
        value =>
          Number(value).toFixed(
            digits
          )
      )
      .join(", ");
  }

  setImuState(
    state,
    text
  ) {
    this.chip?.classList.remove(
      "ok",
      "warning",
      "error"
    );

    this.chip?.classList.add(
      state
    );

    if (this.chipText) {
      this.chipText.textContent =
        text;
    }
  }

  setActive(active) {
    this.panel?.classList.toggle(
      "hidden",
      !active
    );
  }
}