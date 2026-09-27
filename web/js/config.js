"use strict";

async function loadConfiguration() {
  const response =
    await fetch(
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
      `This dashboard requires the unified server on port 8081. Configuration request returned ${response.status}.`
    );
  }

  const configuration =
    await response.json();

  const cloudView =
    configuration.views?.find(
      view => view.id === "cloudView"
    );

  if (
    !cloudView?.source?.browserEndpoint
    || !configuration.mid360?.calibrationEndpoint
  ) {
    throw new Error(
      "Unified MID-360 configuration is incomplete."
    );
  }

  console.info(
    "Using unified backend configuration."
  );

  return configuration;
}

export const CONFIG =
  await loadConfiguration();

export function getViewConfig(viewId) {
  return CONFIG.views.find(
    view => view.id === viewId
  ) ?? null;
}