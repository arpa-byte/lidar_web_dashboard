# Unitree LiDAR Dashboard

A browser-based ROS 2 dashboard for monitoring and calibrating LiDAR data on a Unitree Go2 or another Linux robot platform.

It supports an external Livox MID-360, the Unitree chin LiDAR, horizontal LaserScan data, and person-detection overlays. The dashboard can run as a systemd service, so it continues running after the terminal closes.

## Features

### Livox MID-360

- Live 3D PointCloud2 visualisation
- Roll, pitch, and yaw correction in ROS coordinates
- Raw and corrected-cloud comparison
- Ground-plane reference
- Corrected-Z filtering
- Configurable lower and upper height slice
- MID-360 IMU status and roll/pitch seed values
- Copyable YAML export of accepted correction and slice values

### Unitree chin LiDAR

- Normalized point-cloud visualisation from `/lidar/points`
- Raw point-cloud visualisation from `/utlidar/cloud`
- Horizontal LaserScan visualisation from `/lidar/human_scan`
- Person-detection overlay from `/lidar/person_detections`

### Runtime diagnostics

- Per-stream connection state
- Point counts
- Cloud and render frame rates
- Data age
- WebSocket endpoint information
- Browser-side point-cloud decay and history

## Architecture

```text
LiDAR driver or ROS publisher
            │
            ▼
       ROS 2 topics
            │
            ▼
   dashboard_server.py
            │
            ▼
HTTP and WebSocket service
            │
            ▼
 Browser on laptop or phone
```

The dashboard subscribes to ROS topics locally on the computer running it. The browser receives dashboard data over HTTP and WebSockets.

## Prerequisites

- Ubuntu with systemd
- ROS 2 Humble
- Python 3
- Network access between the browser device and the dashboard host
- A running ROS publisher for every LiDAR stream you want to view

The dashboard does not create LiDAR data itself. A configured topic must be actively publishing for its corresponding view to show live data.

For example:

```bash
ros2 topic hz /livox/lidar
```

A non-zero publishing rate is required for the Livox MID-360 view.

### Python dependencies

```bash
python3 -m pip install --user -r requirements.txt
```

ROS packages such as `rclpy`, `sensor_msgs_py`, `sensor_msgs`, and `geometry_msgs` must come from the ROS 2 Humble installation, not pip.

### Livox MID-360

The MID-360 requires:

- [Livox-SDK2](https://github.com/Livox-SDK/Livox-SDK2)
- [livox_ros_driver2](https://github.com/Livox-SDK/livox_ros_driver2)
- a built ROS 2 workspace containing `livox_ros_driver2`
- a running driver publishing `/livox/lidar`
- optionally, `/livox/imu` for IMU display and tilt seeding

The dashboard itself consumes ROS topics. It does not directly initialise the MID-360.

## ROS topic configuration

Configure stream topics in:

```text
dashboard_config.yaml
```

Default sources:

| Source | ROS topic | ROS type |
|---|---|---|
| Livox MID-360 cloud | `/livox/lidar` | `sensor_msgs/msg/PointCloud2` |
| Livox MID-360 IMU | `/livox/imu` | `sensor_msgs/msg/Imu` |
| Unitree normalized chin cloud | `/lidar/points` | `sensor_msgs/msg/PointCloud2` |
| Unitree raw chin cloud | `/utlidar/cloud` | `sensor_msgs/msg/PointCloud2` |
| Horizontal scan | `/lidar/human_scan` | `sensor_msgs/msg/LaserScan` |
| Person detections | `/lidar/person_detections` | `geometry_msgs/msg/PoseArray` |

Change the topic names in `dashboard_config.yaml` if your ROS graph differs.

## Install as a systemd service

Make the installer executable:

```bash
chmod +x install-dashboard-service.sh
```

Validate configuration without changing system files or services:

```bash
./install-dashboard-service.sh \
  --dry-run \
  --port 8081 \
  --bind 0.0.0.0 \
  --ros-overlay ../ws_livox/install/setup.bash
```

The example assumes this sibling layout:

```text
parent-directory/
├── lidar_dashboard/
└── ws_livox/
```

If the Livox workspace is elsewhere, provide its actual overlay path:

```bash
./install-dashboard-service.sh \
  --dry-run \
  --ros-overlay /path/to/ws_livox/install/setup.bash
```

Install or reconfigure the service:

```bash
./install-dashboard-service.sh
```

The installer creates or updates:

```text
unitree-dashboard.service
```

It can also disable the older duplicate services that use ports `8080` and `8765`.

## Network access

Use `0.0.0.0` as the bind address in almost all deployments. It allows the dashboard to listen on every active network interface.

Do not use:

- the laptop IP address;
- the LiDAR IP address;
- `127.0.0.1`, unless browser access is required only on the dashboard host.

Find available host addresses:

```bash
hostname -I
```

Open the dashboard from a browser:

```text
http://<host-ip>:8081/
```

This works through shared Wi-Fi, direct Ethernet, a robot hotspot, or Tailscale. The browser automatically uses the same host and port for its WebSocket connections.

## Service management

```bash
sudo systemctl status unitree-dashboard.service
sudo systemctl restart unitree-dashboard.service
sudo journalctl -u unitree-dashboard.service -f
```

Verify the dashboard API and Livox data:

```bash
curl -sS http://127.0.0.1:8081/api/status |
python3 -c 'import json,sys; s=json.load(sys.stdin); print(s["cloud"]); print(s["imu"])'
```

For the MID-360, `cloud.receivedFrames` must increase and `dataAgeMs` should remain low.

## MID-360 calibration workflow

1. Open the Livox cloud view.
2. Keep **Show raw point cloud** disabled.
3. Adjust roll, pitch, and yaw until the point cloud is level.
4. Enable the corrected-height slice.
5. Adjust the bottom and top Z limits for the required perception band.
6. Copy the calibration YAML block.

Example export:

```yaml
mid360_calibration:
  roll_deg: 0.9
  pitch_deg: 19.9
  yaw_deg: 0.0
  slice_enabled: true
  slice_min_z_m: -0.03
  slice_max_z_m: 1.23
```

Processing order:

```text
rotation → below-plane rejection → corrected-Z slice → browser sampling
```

The exported values can be reused by another obstacle-avoidance, tracking, or perception pipeline if it uses the same sensor mounting frame and ROS-axis convention:

```text
X = forward
Y = left
Z = up
```

## Security

The dashboard does not include authentication or TLS by default. Use it only on a trusted robot network, private Wi-Fi, direct Ethernet connection, or protected VPN.