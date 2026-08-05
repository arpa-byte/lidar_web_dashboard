"use strict";

function createLegacyConfiguration() {
  const host = window.location.hostname;

  return {
    dashboard: {
      title: "Unitree Go2 Perception Dashboard",
      subtitle: "Livox MID360 · Legacy bridge mode",
      host
    },

    timing: {
      staleAfterMs: 2000,
      reconnectDelayMs: 2000
    },

    rendering: {
      maximumPixelRatio: 1.5,
      maximumHistoryFrames: 25
    },

    views: [
      {
        id: "cloudView",
        label: "Livox 3D Cloud",
        enabled: true,
        renderer: "pointcloud3d",

        source: {
          rosTopic: "/livox/lidar",
          rosType: "sensor_msgs/msg/PointCloud2",
          transport: "binary-websocket",
          browserEndpoint: `ws://${host}:8765`
        }
      },

      {
        id: "scanView",
        label: "Horizontal LaserScan",
        enabled: true,
        renderer: "laserscan2d",

        source: {
          rosTopic: "/lidar/human_scan",
          rosType: "sensor_msgs/msg/LaserScan",
          transport: "json-websocket",
          browserEndpoint: `ws://${host}:8766`
        }
      },

      {
        id: "drowView",
        label: "DROW3 Detections",
        enabled: false,
        renderer: "detections2d",

        source: {
          rosTopic: null,
          rosType: null,
          transport: null,
          browserEndpoint: null
        }
      },

      {
        id: "tracksView",
        label: "Person Tracks",
        enabled: false,
        renderer: "tracks2d",

        source: {
          rosTopic: null,
          rosType: null,
          transport: null,
          browserEndpoint: null
        }
      },

      {
        id: "tfView",
        label: "TF Frames",
        enabled: false,
        renderer: "tf3d",

        source: {
          rosTopic: "/tf",
          rosType: "tf2_msgs/msg/TFMessage",
          transport: null,
          browserEndpoint: null
        }
      }
    ],

    pointCloud: {
      defaults: {
        pointSize: 0.025,
        opacity: 1.0,
        decaySeconds: 0.0,
        colorMode: "solid",
        solidColor: "#00ff88",
        backgroundColor: "#000000",
        gridVisible: true,
        axesVisible: true,
        sizeAttenuation: true
      },

      cameras: {
        default: [5, 5, 5],
        top: [0, 10, 0.001],
        front: [10, 0, 0],
        side: [0, 0, 10],
        target: [0, 0, 0]
      }
    },

    laserScan: {
      defaults: {
        metersPerHalfView: 10,
        pointSizePixels: 3,
        pointColor: "#2ee68a",
        backgroundColor: "#05080c",
        robotColor: "#54a8ff",
        gridVisible: true
      }
    }
  };
}

async function loadConfiguration() {
  const fallbackConfiguration =
    createLegacyConfiguration();

  try {
    const response = await fetch(
      "/api/config",
      {
        cache: "no-store",
        headers: {
          Accept: "application/json"
        }
      }
    );

    if (!response.ok) {
      throw new Error(
        `Configuration request returned ${response.status}`
      );
    }

    const backendConfiguration =
      await response.json();

    console.info(
      "Using unified backend configuration."
    );

    return backendConfiguration;
  } catch (error) {
    console.warn(
      "Unified configuration unavailable; using legacy bridges.",
      error
    );

    return fallbackConfiguration;
  }
}

export const CONFIG =
  await loadConfiguration();

export function getViewConfig(viewId) {
  return CONFIG.views.find(
    view => view.id === viewId
  ) ?? null;
}