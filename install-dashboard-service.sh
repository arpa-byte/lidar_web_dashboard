#!/usr/bin/env bash
set -Eeuo pipefail

DASHBOARD_DIRECTORY="$(
  cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &&
    pwd
)"

DASHBOARD_SERVER="${DASHBOARD_DIRECTORY}/dashboard_server.py"
SERVICE_NAME="unitree-dashboard.service"
SERVICE_PATH="/etc/systemd/system/${SERVICE_NAME}"

PORT=""
BIND_ADDRESS=""
ROS_OVERLAY=""
DRY_RUN=false

fail() {
  printf 'Setup failed: %s\n' "$1" >&2
  exit 1
}

usage() {
  printf '%s\n' \
    "Usage: ./install-dashboard-service.sh [options]" \
    "" \
    "Options:" \
    "  --port PORT          Dashboard port, default: 8081" \
    "  --bind ADDRESS       Jetson bind address, default: 0.0.0.0" \
    "  --ros-overlay PATH   ws_livox install/setup.bash path" \
    "  --dry-run            Validate and print the service without changing anything" \
    "  --help               Show this help"
}

prompt_value() {
  local label="$1"
  local default_value="$2"
  local value=""

  read -r -p "${label} [${default_value}]: " value
  printf '%s' "${value:-$default_value}"
}

render_service_unit() {
  cat <<EOF
[Unit]
Description=Unitree Go2 Unified Perception Dashboard
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=${USER}
Group=$(id -gn)
WorkingDirectory=${DASHBOARD_DIRECTORY}
Environment=HOME=${HOME}
Environment=USER=${USER}
Environment=PYTHONUNBUFFERED=1
Environment=UNITREE_DASHBOARD_HOST=${BIND_ADDRESS}
Environment=UNITREE_DASHBOARD_PORT=${PORT}
ExecStart=/bin/bash -lc 'source /opt/ros/humble/setup.bash && source ${ROS_OVERLAY} && exec /usr/bin/python3 ${DASHBOARD_SERVER}'
Restart=on-failure
RestartSec=3
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
EOF
}

while (( $# > 0 )); do
  case "$1" in
    --port)
      (( $# >= 2 )) || fail "--port requires a value."
      PORT="$2"
      shift 2
      ;;
    --bind)
      (( $# >= 2 )) || fail "--bind requires a value."
      BIND_ADDRESS="$2"
      shift 2
      ;;
    --ros-overlay)
      (( $# >= 2 )) || fail "--ros-overlay requires a value."
      ROS_OVERLAY="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown option: $1"
      ;;
  esac
done

if (( EUID == 0 )); then
  fail "Run this script as the normal robot user, not as root."
fi

command -v systemctl >/dev/null || fail "systemctl is required."
command -v python3 >/dev/null || fail "python3 is required."

[[ -f "$DASHBOARD_SERVER" ]] || fail \
  "dashboard_server.py was not found beside this installer."

[[ -f "/opt/ros/humble/setup.bash" ]] || fail \
  "ROS 2 Humble setup.bash was not found."

if [[ -z "$PORT" ]]; then
  PORT="$(prompt_value "Dashboard port" "8081")"
fi

if [[ -z "$BIND_ADDRESS" ]]; then
  BIND_ADDRESS="$(prompt_value "Jetson bind address" "0.0.0.0")"
fi

if [[ -z "$ROS_OVERLAY" ]]; then
  ROS_OVERLAY="$(prompt_value \
    "ws_livox setup.bash path" \
    "${DASHBOARD_DIRECTORY}/../ws_livox/install/setup.bash")"
fi

[[ "$PORT" =~ ^[0-9]+$ ]] || fail \
  "Port must be numeric."

if (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  fail "Port must be between 1 and 65535."
fi

[[ "$BIND_ADDRESS" =~ ^[A-Za-z0-9._:-]+$ ]] || fail \
  "Bind address contains unsupported characters."

[[ -f "$ROS_OVERLAY" ]] || fail \
  "ROS overlay does not exist: ${ROS_OVERLAY}"

case "$DASHBOARD_DIRECTORY" in
  *" "*|*"'"*)
    fail "Dashboard path must not contain spaces or apostrophes."
    ;;
esac

case "$ROS_OVERLAY" in
  *" "*|*"'"*)
    fail "ROS-overlay path must not contain spaces or apostrophes."
    ;;
esac

printf '\nConfiguration is valid.\n'
printf 'Dashboard directory: %s\n' "$DASHBOARD_DIRECTORY"
printf 'ROS overlay: %s\n' "$ROS_OVERLAY"
printf 'Bind address: %s\n' "$BIND_ADDRESS"
printf 'Port: %s\n' "$PORT"

if [[ "$DRY_RUN" == true ]]; then
  printf '\nDry run: no files or services will be changed.\n\n'
  render_service_unit
  exit 0
fi

command -v sudo >/dev/null || fail "sudo is required."
sudo -v

render_service_unit |
  sudo tee "$SERVICE_PATH" >/dev/null

sudo systemctl daemon-reload

if ! sudo systemctl enable --now "$SERVICE_NAME"; then
  sudo systemctl status --no-pager "$SERVICE_NAME" || true
  sudo journalctl -u "$SERVICE_NAME" -n 60 --no-pager || true
  fail "systemd could not start ${SERVICE_NAME}."
fi

if ! sudo systemctl is-active --quiet "$SERVICE_NAME"; then
  sudo systemctl status --no-pager "$SERVICE_NAME" || true
  fail "${SERVICE_NAME} is not active."
fi

printf '\nService started successfully.\n'
printf 'Local URL: http://127.0.0.1:%s/\n' "$PORT"
printf 'Jetson addresses: %s\n' "$(hostname -I)"

if curl -fsS \
  "http://127.0.0.1:${PORT}/api/status" \
  >/dev/null; then
  printf 'Dashboard HTTP API: responding\n'
else
  printf 'Dashboard service is active, but the HTTP API is not ready yet.\n'
fi

for legacy_service in \
  unitree-lidar-web.service \
  unitree-lidar-websocket.service
do
  if sudo systemctl is-active --quiet "$legacy_service"; then
    read -r -p \
      "Disable legacy ${legacy_service}? [Y/n]: " \
      answer

    if [[ ! "$answer" =~ ^[Nn]$ ]]; then
      sudo systemctl disable --now "$legacy_service"
      printf 'Disabled %s\n' "$legacy_service"
    fi
  fi
done