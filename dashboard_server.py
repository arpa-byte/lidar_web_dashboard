#!/usr/bin/env python3

from __future__ import annotations

import asyncio
import json
import math
import os
import threading
import time
from pathlib import Path
from typing import Any, Optional, Set

import numpy as np
import rclpy
import sensor_msgs_py.point_cloud2 as pc2
import yaml

from aiohttp import WSMsgType, web
from geometry_msgs.msg import PoseArray
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import (
    QoSHistoryPolicy,
    QoSProfile,
    QoSReliabilityPolicy,
)
from sensor_msgs.msg import Imu, LaserScan, PointCloud2


# =============================================================================
# Paths and configuration
# =============================================================================

SCRIPT_DIRECTORY = Path(__file__).resolve().parent
CONFIG_PATH = SCRIPT_DIRECTORY / "dashboard_config.yaml"


def load_configuration() -> dict[str, Any]:
    """Load and validate the dashboard YAML configuration."""

    if not CONFIG_PATH.is_file():
        raise FileNotFoundError(
            f"Dashboard configuration does not exist: {CONFIG_PATH}"
        )

    with CONFIG_PATH.open("r", encoding="utf-8") as config_file:
        configuration = yaml.safe_load(config_file)

    if not isinstance(configuration, dict):
        raise ValueError(
            "dashboard_config.yaml must contain a YAML mapping."
        )

    required_sections = (
        "server",
        "streams",
        "timing",
        "rendering",
        "point_cloud",
        "laser_scan",
        "detections",
        "mid360_calibration",
    )

    for section_name in required_sections:
        if section_name not in configuration:
            raise ValueError(
                f"Missing configuration section: {section_name}"
            )

    required_streams = (
        "cloud",
        "imu",
        "utlidar",
        "utlidar_raw",
        "scan",
        "drow3",
        "tracks",
        "tf",
    )

    streams = configuration["streams"]

    if not isinstance(streams, dict):
        raise ValueError(
            "The streams configuration must be a YAML mapping."
        )

    for stream_name in required_streams:
        if stream_name not in streams:
            raise ValueError(
                f"Missing stream configuration: {stream_name}"
            )

    return configuration


CONFIG = load_configuration()


def configured_server_host() -> str:
    return os.environ.get(
        "UNITREE_DASHBOARD_HOST",
        str(CONFIG["server"]["host"]),
    )


def configured_server_port() -> int:
    value = os.environ.get(
        "UNITREE_DASHBOARD_PORT",
        str(CONFIG["server"]["port"]),
    )

    try:
        port = int(value)
    except ValueError as error:
        raise ValueError(
            "UNITREE_DASHBOARD_PORT must be an integer."
        ) from error

    if port < 1 or port > 65535:
        raise ValueError(
            "UNITREE_DASHBOARD_PORT must be between 1 and 65535."
        )

    return port


# =============================================================================
# Shared application state
# =============================================================================

class DashboardState:
    """Shared state between the ROS thread and aiohttp event loop."""

    def __init__(self) -> None:
        self.event_loop: Optional[asyncio.AbstractEventLoop] = None

        # Async events used to wake individual broadcast loops.
        self.cloud_event: Optional[asyncio.Event] = None
        self.utlidar_event: Optional[asyncio.Event] = None
        self.utlidar_raw_event: Optional[asyncio.Event] = None
        self.scan_event: Optional[asyncio.Event] = None
        self.detection_event: Optional[asyncio.Event] = None
        # IMU is returned through /api/status, so it does not require
        # another high-frequency WebSocket broadcast loop.

        # Connected browser clients per stream.
        self.cloud_clients: Set[web.WebSocketResponse] = set()
        self.utlidar_clients: Set[web.WebSocketResponse] = set()
        self.utlidar_raw_clients: Set[web.WebSocketResponse] = set()
        self.scan_clients: Set[web.WebSocketResponse] = set()
        self.detection_clients: Set[web.WebSocketResponse] = set()

        # Locks protecting data shared between ROS and asyncio threads.
        self.cloud_lock = threading.Lock()
        self.utlidar_lock = threading.Lock()
        self.utlidar_raw_lock = threading.Lock()
        self.scan_lock = threading.Lock()
        self.detection_lock = threading.Lock()
        self.imu_lock = threading.Lock()
        self.calibration_lock = threading.Lock()

        # Latest-frame-only stream buffers.
        self.latest_cloud: Optional[bytes] = None
        self.latest_utlidar_cloud: Optional[bytes] = None
        self.latest_utlidar_raw_cloud: Optional[bytes] = None
        self.latest_scan: Optional[str] = None
        self.latest_detections: Optional[str] = None
        self.latest_imu: Optional[dict[str, Any]] = None

        calibration_config = CONFIG["mid360_calibration"]

        self.mid360_calibration: dict[str, Any] = {
            "roll_deg": float(
                calibration_config["roll_deg"]
            ),
            "pitch_deg": float(
                calibration_config["pitch_deg"]
            ),
            "yaw_deg": float(
                calibration_config["yaw_deg"]
            ),
            "slice_enabled": bool(
                calibration_config["slice_enabled"]
            ),
            "raw_view_enabled": bool(
                calibration_config["raw_view_enabled"]
            ),
            "ground_plane_visible": bool(
                calibration_config["ground_plane_visible"]
            ),
            "hide_below_ground": bool(
                calibration_config["hide_below_ground"]
            ),
            "slice_min_z_m": float(
                calibration_config["slice_min_z_m"]
            ),
            "slice_max_z_m": float(
                calibration_config["slice_max_z_m"]
            ),
            "maximum_points": int(
                CONFIG["streams"]["cloud"].get(
                    "maximum_points",
                    15000,
                )
            ),
        }

        # Total number of ROS messages received.
        self.cloud_received_count = 0
        self.utlidar_received_count = 0
        self.utlidar_raw_received_count = 0
        self.scan_received_count = 0
        self.detection_received_count = 0
        self.imu_received_count = 0

        # Last ROS-message arrival time.
        self.cloud_last_received_monotonic: Optional[float] = None
        self.utlidar_last_received_monotonic: Optional[float] = None
        self.utlidar_raw_last_received_monotonic: Optional[float] = None
        self.scan_last_received_monotonic: Optional[float] = None
        self.detection_last_received_monotonic: Optional[float] = None
        self.imu_last_received_monotonic: Optional[float] = None

        self.ros_thread: Optional[threading.Thread] = None
        self.ros_node: Optional["DashboardRosNode"] = None


STATE = DashboardState()


def mid360_calibration_snapshot() -> dict[str, Any]:
    """Return a thread-safe copy of the current MID-360 calibration."""

    with STATE.calibration_lock:
        return dict(
            STATE.mid360_calibration
        )

# =============================================================================
# ROS message conversion
# =============================================================================

def point_cloud_to_z_up(
    message: PointCloud2,
    calibration: Optional[dict[str, Any]] = None,
) -> Optional[bytes]:
    """
    Convert PointCloud2 XYZ fields to packed viewer XYZ float32 data.

    If calibration is supplied, correction is performed in ROS axes:

        X = forward
        Y = left
        Z = up

    Rotation order:

        Rz(yaw) * Ry(pitch) * Rx(roll)

    The height slice is applied after rotation.

    Viewer coordinates:

        ROS x  -> viewer x
        ROS z  -> viewer y
        ROS -y -> viewer z
    """

    points = pc2.read_points(
        message,
        field_names=("x", "y", "z"),
        skip_nans=True,
    )

    if points.size == 0:
        return None

    x = np.asarray(
        points["x"],
        dtype=np.float32,
    )

    y = np.asarray(
        points["y"],
        dtype=np.float32,
    )

    z = np.asarray(
        points["z"],
        dtype=np.float32,
    )

    ros_points = np.column_stack(
        (x, y, z)
    ).astype(
        np.float32,
        copy=False,
    )

    if calibration is not None:
        raw_view_enabled = bool(
            calibration["raw_view_enabled"]
        )

        if not raw_view_enabled:
            roll = math.radians(
                float(calibration["roll_deg"])
            )

            pitch = math.radians(
                float(calibration["pitch_deg"])
            )

            yaw = math.radians(
                float(calibration["yaw_deg"])
            )

            cr = math.cos(roll)
            sr = math.sin(roll)
            cp = math.cos(pitch)
            sp = math.sin(pitch)
            cy = math.cos(yaw)
            sy = math.sin(yaw)

            rotation = np.array(
                [
                    [
                        cy * cp,
                        cy * sp * sr - sy * cr,
                        cy * sp * cr + sy * sr,
                    ],
                    [
                        sy * cp,
                        sy * sp * sr + cy * cr,
                        sy * sp * cr - cy * sr,
                    ],
                    [
                        -sp,
                        cp * sr,
                        cp * cr,
                    ],
                ],
                dtype=np.float32,
            )

            ros_points = (
                ros_points @ rotation.T
            )

            if bool(
                calibration["hide_below_ground"]
            ):
                ros_points = ros_points[
                    ros_points[:, 2] >= 0.0
                ]

            if bool(
                calibration["slice_enabled"]
            ):
                minimum_z = float(
                    calibration["slice_min_z_m"]
                )

                maximum_z = float(
                    calibration["slice_max_z_m"]
                )

                height_mask = (
                    (ros_points[:, 2] >= minimum_z)
                    & (ros_points[:, 2] <= maximum_z)
                )

                ros_points = ros_points[
                    height_mask
                ]

        maximum_points = int(
            calibration["maximum_points"]
        )

        point_count = ros_points.shape[0]

        if (
            maximum_points > 0
            and point_count > maximum_points
        ):
            sample_indices = np.linspace(
                0,
                point_count - 1,
                maximum_points,
                dtype=np.int64,
            )

            ros_points = ros_points[
                sample_indices
            ]

    if ros_points.shape[0] == 0:
        return None

    output = np.empty(
        (ros_points.shape[0], 3),
        dtype=np.float32,
    )

    output[:, 0] = ros_points[:, 0]
    output[:, 1] = ros_points[:, 2]
    output[:, 2] = -ros_points[:, 1]

    return output.tobytes()




def imu_to_dictionary(
    message: Imu,
    topic_name: str,
) -> dict[str, Any]:
    """
    Convert a sensor_msgs/Imu message to browser-ready values.

    If the driver supplies a valid orientation quaternion, all three Euler
    angles are displayed. Otherwise roll and pitch are estimated from gravity.
    A raw accelerometer cannot determine absolute yaw.
    """

    acceleration_x = float(
        message.linear_acceleration.x
    )
    acceleration_y = float(
        message.linear_acceleration.y
    )
    acceleration_z = float(
        message.linear_acceleration.z
    )

    quaternion_x = float(
        message.orientation.x
    )
    quaternion_y = float(
        message.orientation.y
    )
    quaternion_z = float(
        message.orientation.z
    )
    quaternion_w = float(
        message.orientation.w
    )

    quaternion_norm = math.sqrt(
        quaternion_x * quaternion_x
        + quaternion_y * quaternion_y
        + quaternion_z * quaternion_z
        + quaternion_w * quaternion_w
    )

    orientation_available = (
        message.orientation_covariance[0] >= 0.0
        and quaternion_norm > 0.5
    )

    yaw_deg: Optional[float]

    if orientation_available:
        quaternion_x /= quaternion_norm
        quaternion_y /= quaternion_norm
        quaternion_z /= quaternion_norm
        quaternion_w /= quaternion_norm

        roll = math.atan2(
            2.0 * (
                quaternion_w * quaternion_x
                + quaternion_y * quaternion_z
            ),
            1.0 - 2.0 * (
                quaternion_x * quaternion_x
                + quaternion_y * quaternion_y
            ),
        )

        pitch_term = 2.0 * (
            quaternion_w * quaternion_y
            - quaternion_z * quaternion_x
        )

        pitch = math.asin(
            max(
                -1.0,
                min(
                    1.0,
                    pitch_term,
                ),
            )
        )

        yaw = math.atan2(
            2.0 * (
                quaternion_w * quaternion_z
                + quaternion_x * quaternion_y
            ),
            1.0 - 2.0 * (
                quaternion_y * quaternion_y
                + quaternion_z * quaternion_z
            ),
        )

        roll_deg = math.degrees(roll)
        pitch_deg = math.degrees(pitch)
        yaw_deg = math.degrees(yaw)
        orientation_source = "quaternion"
    else:
        roll_deg = math.degrees(
            math.atan2(
                acceleration_y,
                acceleration_z,
            )
        )

        pitch_deg = math.degrees(
            math.atan2(
                -acceleration_x,
                math.sqrt(
                    acceleration_y * acceleration_y
                    + acceleration_z * acceleration_z
                ),
            )
        )

        yaw_deg = None
        orientation_source = "accelerometer"

    return {
        "topic": topic_name,
        "frame_id": message.header.frame_id,
        "stamp": {
            "sec": int(message.header.stamp.sec),
            "nanosec": int(message.header.stamp.nanosec),
        },
        "orientation": {
            "roll_deg": roll_deg,
            "pitch_deg": pitch_deg,
            "yaw_deg": yaw_deg,
            "source": orientation_source,
        },
        "angular_velocity_rad_s": {
            "x": float(message.angular_velocity.x),
            "y": float(message.angular_velocity.y),
            "z": float(message.angular_velocity.z),
        },
        "linear_acceleration_m_s2": {
            "x": acceleration_x,
            "y": acceleration_y,
            "z": acceleration_z,
        },
    }

def laser_scan_to_json(
    message: LaserScan,
    topic_name: str,
) -> str:
    """Convert LaserScan to compact browser-ready JSON."""

    points: list[list[float]] = []

    angle = float(message.angle_min)

    for range_value in message.ranges:
        current_range = float(range_value)

        if (
            math.isfinite(current_range)
            and current_range >= message.range_min
            and current_range <= message.range_max
        ):
            x = current_range * math.cos(angle)
            y = current_range * math.sin(angle)

            points.append([x, y])

        angle += float(message.angle_increment)

    payload = {
        "type": "laser_scan",
        "topic": topic_name,
        "frame_id": message.header.frame_id,
        "stamp": {
            "sec": message.header.stamp.sec,
            "nanosec": message.header.stamp.nanosec,
        },
        "angle_min": float(message.angle_min),
        "angle_max": float(message.angle_max),
        "angle_increment": float(message.angle_increment),
        "range_min": float(message.range_min),
        "range_max": float(message.range_max),
        "beam_count": len(message.ranges),
        "valid_point_count": len(points),
        "points": points,
    }

    return json.dumps(
        payload,
        separators=(",", ":"),
    )


def pose_array_to_json(
    message: PoseArray,
    topic_name: str,
) -> str:
    """
    Convert a PoseArray containing DROW3 person detections to JSON.

    PoseArray does not provide persistent track IDs or confidence values.
    The index values generated here are local to the current message only.
    """

    detections: list[dict[str, Any]] = []

    for index, pose in enumerate(message.poses):
        detections.append(
            {
                "index": index,
                "x": float(pose.position.x),
                "y": float(pose.position.y),
                "z": float(pose.position.z),
                "orientation": {
                    "x": float(pose.orientation.x),
                    "y": float(pose.orientation.y),
                    "z": float(pose.orientation.z),
                    "w": float(pose.orientation.w),
                },
            }
        )

    payload = {
        "type": "person_detections",
        "topic": topic_name,
        "frame_id": message.header.frame_id,
        "stamp": {
            "sec": message.header.stamp.sec,
            "nanosec": message.header.stamp.nanosec,
        },
        "detection_count": len(detections),
        "detections": detections,
    }

    return json.dumps(
        payload,
        separators=(",", ":"),
    )


# =============================================================================
# ROS node
# =============================================================================

class DashboardRosNode(Node):
    """ROS 2 subscriptions used by the web dashboard."""

    def __init__(self) -> None:
        super().__init__("unitree_dashboard")

        stream_config = CONFIG["streams"]

        self.cloud_config = stream_config["cloud"]
        self.imu_config = stream_config["imu"]
        self.utlidar_config = stream_config["utlidar"]
        self.utlidar_raw_config = stream_config["utlidar_raw"]
        self.scan_config = stream_config["scan"]
        self.detection_config = stream_config["drow3"]

        self.cloud_subscription = None
        self.imu_subscription = None
        self.utlidar_subscription = None
        self.utlidar_raw_subscription = None
        self.scan_subscription = None
        self.detection_subscription = None
        self.cloud_last_processed_monotonic = 0.0
        self.imu_last_processed_monotonic = 0.0

        self.create_cloud_subscription()
        self.create_imu_subscription()
        self.create_utlidar_subscription()
        self.create_utlidar_raw_subscription()
        self.create_scan_subscription()
        self.create_detection_subscription()

    @staticmethod
    def create_sensor_qos(
        stream_configuration: dict[str, Any],
    ) -> QoSProfile:
        """Create a BEST_EFFORT sensor-style QoS profile."""

        return QoSProfile(
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=int(
                stream_configuration.get(
                    "qos_depth",
                    10,
                )
            ),
            reliability=QoSReliabilityPolicy.BEST_EFFORT,
        )

    def create_cloud_subscription(self) -> None:
        if not self.cloud_config.get("enabled", False):
            self.get_logger().info(
                "Cloud stream is disabled in dashboard_config.yaml"
            )
            return

        topic_name = str(
            self.cloud_config["ros_topic"]
        )

        self.cloud_subscription = self.create_subscription(
            PointCloud2,
            topic_name,
            self.cloud_callback,
            self.create_sensor_qos(
                self.cloud_config
            ),
        )

        self.get_logger().info(
            f"Cloud subscription: {topic_name}"
        )

    def create_imu_subscription(self) -> None:
        if not self.imu_config.get("enabled", False):
            self.get_logger().info(
                "MID-360 IMU is disabled in dashboard_config.yaml"
            )
            return

        topic_name = str(
            self.imu_config["ros_topic"]
        )

        self.imu_subscription = self.create_subscription(
            Imu,
            topic_name,
            self.imu_callback,
            self.create_sensor_qos(
                self.imu_config
            ),
        )

        self.get_logger().info(
            f"MID-360 IMU subscription: {topic_name}"
        )

    
    def create_utlidar_subscription(self) -> None:
        if not self.utlidar_config.get("enabled", False):
            self.get_logger().info(
                "Unitree chin LiDAR stream is disabled "
                "in dashboard_config.yaml"
            )
            return

        topic_name = str(
            self.utlidar_config["ros_topic"]
        )

        self.utlidar_subscription = self.create_subscription(
            PointCloud2,
            topic_name,
            self.utlidar_callback,
            self.create_sensor_qos(
                self.utlidar_config
            ),
        )

        self.get_logger().info(
            f"Unitree chin LiDAR subscription: {topic_name}"
        )

    def create_utlidar_raw_subscription(self) -> None:
        if not self.utlidar_raw_config.get("enabled", False):
            self.get_logger().info(
                "Unitree raw chin LiDAR stream is disabled "
                "in dashboard_config.yaml"
            )
            return

        topic_name = str(
            self.utlidar_raw_config["ros_topic"]
        )

        self.utlidar_raw_subscription = self.create_subscription(
            PointCloud2,
            topic_name,
            self.utlidar_raw_callback,
            self.create_sensor_qos(
                self.utlidar_raw_config
            ),
        )

        self.get_logger().info(
            f"Unitree raw chin LiDAR subscription: {topic_name}"
        )

    def create_scan_subscription(self) -> None:
        if not self.scan_config.get("enabled", False):
            self.get_logger().info(
                "LaserScan stream is disabled in dashboard_config.yaml"
            )
            return

        topic_name = str(
            self.scan_config["ros_topic"]
        )

        self.scan_subscription = self.create_subscription(
            LaserScan,
            topic_name,
            self.scan_callback,
            self.create_sensor_qos(
                self.scan_config
            ),
        )

        self.get_logger().info(
            f"LaserScan subscription: {topic_name}"
        )

    def create_detection_subscription(self) -> None:
        if not self.detection_config.get("enabled", False):
            self.get_logger().info(
                "DROW3 detection stream is disabled "
                "in dashboard_config.yaml"
            )
            return

        topic_name = str(
            self.detection_config["ros_topic"]
        )

        self.detection_subscription = self.create_subscription(
            PoseArray,
            topic_name,
            self.detection_callback,
            self.create_sensor_qos(
                self.detection_config
            ),
        )

        self.get_logger().info(
            f"DROW3 detection subscription: {topic_name}"
        )

    def cloud_callback(
        self,
        message: PointCloud2,
    ) -> None:
        now = time.monotonic()

        with STATE.cloud_lock:
            STATE.cloud_received_count += 1
            STATE.cloud_last_received_monotonic = now

        # Do not unpack and transform large clouds when no browser is
        # consuming the MID-360 stream.
        if not STATE.cloud_clients:
            return

        maximum_fps = float(
            self.cloud_config.get(
                "maximum_fps",
                5.0,
            )
        )

        minimum_period = (
            1.0 / maximum_fps
        )

        if (
            now
            - self.cloud_last_processed_monotonic
            < minimum_period
        ):
            return

        self.cloud_last_processed_monotonic = now

        try:
            encoded_cloud = point_cloud_to_z_up(
                message,
                mid360_calibration_snapshot(),
            )
        except Exception as error:
            self.get_logger().error(
                f"MID-360 PointCloud conversion failed: {error}"
            )
            return

        if encoded_cloud is None:
            return

        with STATE.cloud_lock:
            STATE.latest_cloud = encoded_cloud

        if (
            STATE.event_loop is not None
            and STATE.cloud_event is not None
            and STATE.cloud_clients
        ):
            STATE.event_loop.call_soon_threadsafe(
                STATE.cloud_event.set
            )

    def imu_callback(
        self,
        message: Imu,
    ) -> None:
        now = time.monotonic()

        with STATE.imu_lock:
            STATE.imu_received_count += 1
            STATE.imu_last_received_monotonic = now

        maximum_fps = float(
            self.imu_config.get(
                "maximum_fps",
                10.0,
            )
        )

        minimum_period = (
            1.0 / maximum_fps
        )

        if (
            now
            - self.imu_last_processed_monotonic
            < minimum_period
        ):
            return

        self.imu_last_processed_monotonic = now

        try:
            imu_sample = imu_to_dictionary(
                message,
                str(self.imu_config["ros_topic"]),
            )
        except Exception as error:
            self.get_logger().error(
                f"MID-360 IMU conversion failed: {error}"
            )
            return

        with STATE.imu_lock:
            STATE.latest_imu = imu_sample

    def utlidar_callback(
        self,
        message: PointCloud2,
    ) -> None:
        try:
            encoded_cloud = point_cloud_to_z_up(
                message
            )
        except Exception as error:
            self.get_logger().error(
                f"Unitree chin LiDAR conversion failed: {error}"
            )
            return

        if encoded_cloud is None:
            return

        with STATE.utlidar_lock:
            STATE.latest_utlidar_cloud = encoded_cloud
            STATE.utlidar_received_count += 1
            STATE.utlidar_last_received_monotonic = time.monotonic()

        if (
            STATE.event_loop is not None
            and STATE.utlidar_event is not None
            and STATE.utlidar_clients
        ):
            STATE.event_loop.call_soon_threadsafe(
                STATE.utlidar_event.set
            )

    def utlidar_raw_callback(
        self,
        message: PointCloud2,
    ) -> None:
        try:
            encoded_cloud = point_cloud_to_z_up(
                message
            )
        except Exception as error:
            self.get_logger().error(
                f"Unitree raw chin LiDAR conversion failed: {error}"
            )
            return

        if encoded_cloud is None:
            return

        with STATE.utlidar_raw_lock:
            STATE.latest_utlidar_raw_cloud = encoded_cloud
            STATE.utlidar_raw_received_count += 1
            STATE.utlidar_raw_last_received_monotonic = time.monotonic()

        if (
            STATE.event_loop is not None
            and STATE.utlidar_raw_event is not None
            and STATE.utlidar_raw_clients
        ):
            STATE.event_loop.call_soon_threadsafe(
                STATE.utlidar_raw_event.set
            )

    def scan_callback(
        self,
        message: LaserScan,
    ) -> None:
        try:
            encoded_scan = laser_scan_to_json(
                message,
                str(self.scan_config["ros_topic"]),
            )
        except Exception as error:
            self.get_logger().error(
                f"LaserScan conversion failed: {error}"
            )
            return

        with STATE.scan_lock:
            STATE.latest_scan = encoded_scan
            STATE.scan_received_count += 1
            STATE.scan_last_received_monotonic = time.monotonic()

        if (
            STATE.event_loop is not None
            and STATE.scan_event is not None
            and STATE.scan_clients
        ):
            STATE.event_loop.call_soon_threadsafe(
                STATE.scan_event.set
            )

    def detection_callback(
        self,
        message: PoseArray,
    ) -> None:
        try:
            encoded_detections = pose_array_to_json(
                message,
                str(self.detection_config["ros_topic"]),
            )
        except Exception as error:
            self.get_logger().error(
                f"DROW3 detection conversion failed: {error}"
            )
            return

        with STATE.detection_lock:
            STATE.latest_detections = encoded_detections
            STATE.detection_received_count += 1
            STATE.detection_last_received_monotonic = time.monotonic()

        if (
            STATE.event_loop is not None
            and STATE.detection_event is not None
            and STATE.detection_clients
        ):
            STATE.event_loop.call_soon_threadsafe(
                STATE.detection_event.set
            )


def ros_thread_main() -> None:
    """Run the ROS executor in its own thread."""

    try:
        rclpy.init()

        node = DashboardRosNode()
        STATE.ros_node = node

        try:
            rclpy.spin(node)
        except ExternalShutdownException:
            pass
        finally:
            node.destroy_node()
            STATE.ros_node = None

    except Exception as error:
        print(
            f"ROS dashboard thread failed: {error}",
            flush=True,
        )

    finally:
        if rclpy.ok():
            try:
                rclpy.shutdown()
            except Exception:
                pass


# =============================================================================
# WebSocket sending helpers
# =============================================================================

async def send_cloud_to_client(
    websocket: web.WebSocketResponse,
    payload: bytes,
) -> None:
    try:
        await websocket.send_bytes(payload)
    except Exception:
        STATE.cloud_clients.discard(websocket)

async def send_utlidar_to_client(
    websocket: web.WebSocketResponse,
    payload: bytes,
) -> None:
    try:
        await websocket.send_bytes(payload)
    except Exception:
        STATE.utlidar_clients.discard(websocket)


async def send_utlidar_raw_to_client(
    websocket: web.WebSocketResponse,
    payload: bytes,
) -> None:
    try:
        await websocket.send_bytes(payload)
    except Exception:
        STATE.utlidar_raw_clients.discard(websocket)


async def send_scan_to_client(
    websocket: web.WebSocketResponse,
    payload: str,
) -> None:
    try:
        await websocket.send_str(payload)
    except Exception:
        STATE.scan_clients.discard(websocket)


async def send_detections_to_client(
    websocket: web.WebSocketResponse,
    payload: str,
) -> None:
    try:
        await websocket.send_str(payload)
    except Exception:
        STATE.detection_clients.discard(websocket)


# =============================================================================
# Broadcast loops
# =============================================================================

async def cloud_broadcast_loop(
    application: web.Application,
) -> None:
    """Broadcast the newest cloud to connected cloud clients."""

    del application

    cloud_config = CONFIG["streams"]["cloud"]

    maximum_fps = float(
        cloud_config.get(
            "maximum_fps",
            15.0,
        )
    )

    if maximum_fps <= 0:
        raise ValueError(
            "Cloud maximum_fps must be greater than zero."
        )

    minimum_period = 1.0 / maximum_fps
    event_loop = asyncio.get_running_loop()
    last_send_time = 0.0

    assert STATE.cloud_event is not None

    while True:
        await STATE.cloud_event.wait()
        STATE.cloud_event.clear()

        now = event_loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with STATE.cloud_lock:
            payload = STATE.latest_cloud

        if payload is None or not STATE.cloud_clients:
            continue

        clients = tuple(
            STATE.cloud_clients
        )

        await asyncio.gather(
            *(
                send_cloud_to_client(
                    websocket,
                    payload,
                )
                for websocket in clients
            ),
            return_exceptions=True,
        )

        last_send_time = event_loop.time()

async def utlidar_broadcast_loop(
    application: web.Application,
) -> None:
    """Broadcast the newest Unitree chin-LiDAR cloud."""

    del application

    stream_config = CONFIG["streams"]["utlidar"]

    maximum_fps = float(
        stream_config.get(
            "maximum_fps",
            15.0,
        )
    )

    if maximum_fps <= 0:
        raise ValueError(
            "Unitree chin LiDAR maximum_fps must be greater than zero."
        )

    minimum_period = 1.0 / maximum_fps
    event_loop = asyncio.get_running_loop()
    last_send_time = 0.0

    assert STATE.utlidar_event is not None

    while True:
        await STATE.utlidar_event.wait()
        STATE.utlidar_event.clear()

        now = event_loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with STATE.utlidar_lock:
            payload = STATE.latest_utlidar_cloud

        if payload is None or not STATE.utlidar_clients:
            continue

        clients = tuple(
            STATE.utlidar_clients
        )

        await asyncio.gather(
            *(
                send_utlidar_to_client(
                    websocket,
                    payload,
                )
                for websocket in clients
            ),
            return_exceptions=True,
        )

        last_send_time = event_loop.time()


async def utlidar_raw_broadcast_loop(
    application: web.Application,
) -> None:
    """Broadcast the newest raw Unitree chin-LiDAR cloud."""

    del application

    stream_config = CONFIG["streams"]["utlidar_raw"]

    maximum_fps = float(
        stream_config.get(
            "maximum_fps",
            15.0,
        )
    )

    if maximum_fps <= 0:
        raise ValueError(
            "Unitree raw chin LiDAR maximum_fps must be greater than zero."
        )

    minimum_period = 1.0 / maximum_fps
    event_loop = asyncio.get_running_loop()
    last_send_time = 0.0

    assert STATE.utlidar_raw_event is not None

    while True:
        await STATE.utlidar_raw_event.wait()
        STATE.utlidar_raw_event.clear()

        now = event_loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with STATE.utlidar_raw_lock:
            payload = STATE.latest_utlidar_raw_cloud

        if payload is None or not STATE.utlidar_raw_clients:
            continue

        clients = tuple(
            STATE.utlidar_raw_clients
        )

        await asyncio.gather(
            *(
                send_utlidar_raw_to_client(
                    websocket,
                    payload,
                )
                for websocket in clients
            ),
            return_exceptions=True,
        )

        last_send_time = event_loop.time()


async def scan_broadcast_loop(
    application: web.Application,
) -> None:
    """Broadcast the newest LaserScan to connected scan clients."""

    del application

    scan_config = CONFIG["streams"]["scan"]

    maximum_fps = float(
        scan_config.get(
            "maximum_fps",
            15.0,
        )
    )

    if maximum_fps <= 0:
        raise ValueError(
            "Scan maximum_fps must be greater than zero."
        )

    minimum_period = 1.0 / maximum_fps
    event_loop = asyncio.get_running_loop()
    last_send_time = 0.0

    assert STATE.scan_event is not None

    while True:
        await STATE.scan_event.wait()
        STATE.scan_event.clear()

        now = event_loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with STATE.scan_lock:
            payload = STATE.latest_scan

        if payload is None or not STATE.scan_clients:
            continue

        clients = tuple(
            STATE.scan_clients
        )

        await asyncio.gather(
            *(
                send_scan_to_client(
                    websocket,
                    payload,
                )
                for websocket in clients
            ),
            return_exceptions=True,
        )

        last_send_time = event_loop.time()


async def detection_broadcast_loop(
    application: web.Application,
) -> None:
    """Broadcast the newest DROW3 detections to connected clients."""

    del application

    detection_config = CONFIG["streams"]["drow3"]

    maximum_fps = float(
        detection_config.get(
            "maximum_fps",
            15.0,
        )
    )

    if maximum_fps <= 0:
        raise ValueError(
            "Detection maximum_fps must be greater than zero."
        )

    minimum_period = 1.0 / maximum_fps
    event_loop = asyncio.get_running_loop()
    last_send_time = 0.0

    assert STATE.detection_event is not None

    while True:
        await STATE.detection_event.wait()
        STATE.detection_event.clear()

        now = event_loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with STATE.detection_lock:
            payload = STATE.latest_detections

        if payload is None or not STATE.detection_clients:
            continue

        clients = tuple(
            STATE.detection_clients
        )

        await asyncio.gather(
            *(
                send_detections_to_client(
                    websocket,
                    payload,
                )
                for websocket in clients
            ),
            return_exceptions=True,
        )

        last_send_time = event_loop.time()


# =============================================================================
# WebSocket handlers
# =============================================================================

async def cloud_websocket_handler(
    request: web.Request,
) -> web.WebSocketResponse:
    websocket = web.WebSocketResponse(
        heartbeat=20,
        compress=False,
        max_msg_size=0,
    )

    await websocket.prepare(request)

    STATE.cloud_clients.add(websocket)

    remote = request.remote

    print(
        f"Cloud client connected: {remote}; "
        f"clients={len(STATE.cloud_clients)}",
        flush=True,
    )

    try:
        async for message in websocket:
            if message.type == WSMsgType.ERROR:
                print(
                    "Cloud WebSocket error: "
                    f"{websocket.exception()}",
                    flush=True,
                )
                break
    finally:
        STATE.cloud_clients.discard(websocket)

        print(
            f"Cloud client disconnected: {remote}; "
            f"clients={len(STATE.cloud_clients)}",
            flush=True,
        )

    return websocket


async def utlidar_websocket_handler(
    request: web.Request,
) -> web.WebSocketResponse:
    websocket = web.WebSocketResponse(
        heartbeat=20,
        compress=False,
        max_msg_size=0,
    )

    await websocket.prepare(request)

    STATE.utlidar_clients.add(websocket)

    remote = request.remote

    print(
        f"Unitree chin LiDAR client connected: {remote}; "
        f"clients={len(STATE.utlidar_clients)}",
        flush=True,
    )

    try:
        async for message in websocket:
            if message.type == WSMsgType.ERROR:
                print(
                    "Unitree chin LiDAR WebSocket error: "
                    f"{websocket.exception()}",
                    flush=True,
                )
                break
    finally:
        STATE.utlidar_clients.discard(websocket)

        print(
            f"Unitree chin LiDAR client disconnected: {remote}; "
            f"clients={len(STATE.utlidar_clients)}",
            flush=True,
        )

    return websocket


async def utlidar_raw_websocket_handler(
    request: web.Request,
) -> web.WebSocketResponse:
    websocket = web.WebSocketResponse(
        heartbeat=20,
        compress=False,
        max_msg_size=0,
    )

    await websocket.prepare(request)

    STATE.utlidar_raw_clients.add(websocket)

    remote = request.remote

    print(
        f"Unitree raw chin LiDAR client connected: {remote}; "
        f"clients={len(STATE.utlidar_raw_clients)}",
        flush=True,
    )

    try:
        async for message in websocket:
            if message.type == WSMsgType.ERROR:
                print(
                    "Unitree raw chin LiDAR WebSocket error: "
                    f"{websocket.exception()}",
                    flush=True,
                )
                break
    finally:
        STATE.utlidar_raw_clients.discard(websocket)

        print(
            f"Unitree raw chin LiDAR client disconnected: {remote}; "
            f"clients={len(STATE.utlidar_raw_clients)}",
            flush=True,
        )

    return websocket


async def scan_websocket_handler(
    request: web.Request,
) -> web.WebSocketResponse:
    websocket = web.WebSocketResponse(
        heartbeat=20,
        compress=False,
        max_msg_size=0,
    )

    await websocket.prepare(request)

    STATE.scan_clients.add(websocket)

    remote = request.remote

    print(
        f"Scan client connected: {remote}; "
        f"clients={len(STATE.scan_clients)}",
        flush=True,
    )

    try:
        async for message in websocket:
            if message.type == WSMsgType.ERROR:
                print(
                    "Scan WebSocket error: "
                    f"{websocket.exception()}",
                    flush=True,
                )
                break
    finally:
        STATE.scan_clients.discard(websocket)

        print(
            f"Scan client disconnected: {remote}; "
            f"clients={len(STATE.scan_clients)}",
            flush=True,
        )

    return websocket


async def detection_websocket_handler(
    request: web.Request,
) -> web.WebSocketResponse:
    websocket = web.WebSocketResponse(
        heartbeat=20,
        compress=False,
        max_msg_size=0,
    )

    await websocket.prepare(request)

    STATE.detection_clients.add(websocket)

    remote = request.remote

    print(
        f"Detection client connected: {remote}; "
        f"clients={len(STATE.detection_clients)}",
        flush=True,
    )

    try:
        async for message in websocket:
            if message.type == WSMsgType.ERROR:
                print(
                    "Detection WebSocket error: "
                    f"{websocket.exception()}",
                    flush=True,
                )
                break
    finally:
        STATE.detection_clients.discard(websocket)

        print(
            f"Detection client disconnected: {remote}; "
            f"clients={len(STATE.detection_clients)}",
            flush=True,
        )

    return websocket


# =============================================================================
# HTTP API
# =============================================================================

def websocket_url_for_request(
    request: web.Request,
    path: Optional[str],
) -> Optional[str]:
    """Build a browser-accessible WebSocket URL for the current server."""

    if not path:
        return None

    scheme = (
        "wss"
        if request.scheme == "https"
        else "ws"
    )

    return f"{scheme}://{request.host}{path}"


async def api_config_handler(
    request: web.Request,
) -> web.Response:
    """Return normalized configuration consumed by the frontend."""

    streams = CONFIG["streams"]

    cloud_config = streams["cloud"]
    imu_config = streams["imu"]
    utlidar_config = streams["utlidar"]
    utlidar_raw_config = streams["utlidar_raw"]
    scan_config = streams["scan"]
    drow_config = streams["drow3"]
    tracks_config = streams["tracks"]
    tf_config = streams["tf"]

    response = {
        "dashboard": {
            "title": "Unitree Go2 Perception Dashboard",
            "subtitle": "Unified dashboard server",
            "host": request.host.split(":")[0],
        },

        "timing": {
            "staleAfterMs": int(
                CONFIG["timing"]["stale_after_ms"]
            ),
            "reconnectDelayMs": int(
                CONFIG["timing"]["reconnect_delay_ms"]
            ),
        },

        "rendering": {
            "maximumPixelRatio": float(
                CONFIG["rendering"]["maximum_pixel_ratio"]
            ),
            "maximumHistoryFrames": int(
                CONFIG["rendering"]["maximum_history_frames"]
            ),
        },

        "views": [
            {
                "id": "cloudView",
                "label": cloud_config["label"],
                "enabled": bool(
                    cloud_config["enabled"]
                ),
                "renderer": cloud_config["renderer"],
                "source": {
                    "rosTopic": cloud_config["ros_topic"],
                    "rosType": cloud_config["ros_type"],
                    "transport": "binary-websocket",
                    "browserEndpoint": websocket_url_for_request(
                        request,
                        cloud_config["websocket_path"],
                    ),
                },
            },

            {
                "id": "utlidarView",
                "label": utlidar_config["label"],
                "enabled": bool(
                    utlidar_config["enabled"]
                ),
                "renderer": utlidar_config["renderer"],

                # Keep source as the default for backward compatibility.
                "source": {
                    "id": "points",
                    "label": "Project normalized — /lidar/points",
                    "rosTopic": utlidar_config["ros_topic"],
                    "rosType": utlidar_config["ros_type"],
                    "transport": "binary-websocket",
                    "browserEndpoint": websocket_url_for_request(
                        request,
                        utlidar_config["websocket_path"],
                    ),
                },

                # Unitree view can switch between these sources in-browser.
                "sources": [
                    {
                        "id": "points",
                        "label": "Project normalized — /lidar/points",
                        "rosTopic": utlidar_config["ros_topic"],
                        "rosType": utlidar_config["ros_type"],
                        "transport": "binary-websocket",
                        "browserEndpoint": websocket_url_for_request(
                            request,
                            utlidar_config["websocket_path"],
                        ),
                    },
                    {
                        "id": "raw",
                        "label": "Unitree raw — /utlidar/cloud",
                        "rosTopic": utlidar_raw_config["ros_topic"],
                        "rosType": utlidar_raw_config["ros_type"],
                        "transport": "binary-websocket",
                        "browserEndpoint": websocket_url_for_request(
                            request,
                            utlidar_raw_config["websocket_path"],
                        ),
                    },
                ],
            },

            {
                "id": "scanView",
                "label": scan_config["label"],
                "enabled": bool(
                    scan_config["enabled"]
                ),
                "renderer": scan_config["renderer"],
                "source": {
                    "rosTopic": scan_config["ros_topic"],
                    "rosType": scan_config["ros_type"],
                    "transport": "json-websocket",
                    "browserEndpoint": websocket_url_for_request(
                        request,
                        scan_config["websocket_path"],
                    ),
                },
            },

            {
                "id": "drowView",
                "label": drow_config["label"],
                "enabled": bool(
                    drow_config["enabled"]
                ),
                "renderer": drow_config["renderer"],
                "source": {
                    "rosTopic": drow_config["ros_topic"],
                    "rosType": drow_config["ros_type"],
                    "transport": (
                        "json-websocket"
                        if drow_config["enabled"]
                        else None
                    ),
                    "browserEndpoint": (
                        websocket_url_for_request(
                            request,
                            drow_config["websocket_path"],
                        )
                        if drow_config["enabled"]
                        else None
                    ),
                },
            },

            {
                "id": "tracksView",
                "label": tracks_config["label"],
                "enabled": bool(
                    tracks_config["enabled"]
                ),
                "renderer": tracks_config["renderer"],
                "source": {
                    "rosTopic": tracks_config["ros_topic"],
                    "rosType": tracks_config["ros_type"],
                    "transport": None,
                    "browserEndpoint": None,
                },
            },

            {
                "id": "tfView",
                "label": tf_config["label"],
                "enabled": bool(
                    tf_config["enabled"]
                ),
                "renderer": tf_config["renderer"],
                "source": {
                    "rosTopic": tf_config["ros_topic"],
                    "rosType": tf_config["ros_type"],
                    "transport": None,
                    "browserEndpoint": None,
                },
            },
        ],

        "pointCloud": {
            "defaults": {
                "pointSize": float(
                    CONFIG["point_cloud"]["defaults"]["point_size"]
                ),
                "opacity": float(
                    CONFIG["point_cloud"]["defaults"]["opacity"]
                ),
                "decaySeconds": float(
                    CONFIG["point_cloud"]["defaults"]["decay_seconds"]
                ),
                "colorMode": (
                    CONFIG["point_cloud"]["defaults"]["color_mode"]
                ),
                "solidColor": (
                    CONFIG["point_cloud"]["defaults"]["solid_color"]
                ),
                "backgroundColor": (
                    CONFIG["point_cloud"]["defaults"]["background_color"]
                ),
                "gridVisible": bool(
                    CONFIG["point_cloud"]["defaults"]["grid_visible"]
                ),
                "axesVisible": bool(
                    CONFIG["point_cloud"]["defaults"]["axes_visible"]
                ),
                "sizeAttenuation": bool(
                    CONFIG["point_cloud"]["defaults"]["size_attenuation"]
                ),
            },
            "cameras": CONFIG["point_cloud"]["cameras"],
        },

        "mid360": {
            "statusEndpoint": "/api/status",
            "calibrationEndpoint": "/api/mid360/calibration",
            "calibration": mid360_calibration_snapshot(),
            "imu": {
                "enabled": bool(
                    imu_config["enabled"]
                ),
                "label": imu_config["label"],
                "rosTopic": imu_config["ros_topic"],
                "rosType": imu_config["ros_type"],
            },
        },

        "laserScan": {
            "defaults": {
                "metersPerHalfView": int(
                    CONFIG["laser_scan"]["defaults"][
                        "meters_per_half_view"
                    ]
                ),
                "pointSizePixels": int(
                    CONFIG["laser_scan"]["defaults"][
                        "point_size_pixels"
                    ]
                ),
                "pointColor": (
                    CONFIG["laser_scan"]["defaults"]["point_color"]
                ),
                "backgroundColor": (
                    CONFIG["laser_scan"]["defaults"]["background_color"]
                ),
                "robotColor": (
                    CONFIG["laser_scan"]["defaults"]["robot_color"]
                ),
                "gridVisible": bool(
                    CONFIG["laser_scan"]["defaults"]["grid_visible"]
                ),
            },
        },

        "detections": {
            "defaults": {
                "metersPerHalfView": int(
                    CONFIG["detections"]["defaults"][
                        "meters_per_half_view"
                    ]
                ),
                "markerRadiusPixels": int(
                    CONFIG["detections"]["defaults"][
                        "marker_radius_pixels"
                    ]
                ),
                "markerColor": (
                    CONFIG["detections"]["defaults"]["marker_color"]
                ),
                "markerOutlineColor": (
                    CONFIG["detections"]["defaults"][
                        "marker_outline_color"
                    ]
                ),
                "labelColor": (
                    CONFIG["detections"]["defaults"]["label_color"]
                ),
                "scanPointColor": (
                    CONFIG["detections"]["defaults"]["scan_point_color"]
                ),
                "backgroundColor": (
                    CONFIG["detections"]["defaults"]["background_color"]
                ),
                "robotColor": (
                    CONFIG["detections"]["defaults"]["robot_color"]
                ),
                "gridVisible": bool(
                    CONFIG["detections"]["defaults"]["grid_visible"]
                ),
                "scanOverlayVisible": bool(
                    CONFIG["detections"]["defaults"][
                        "scan_overlay_visible"
                    ]
                ),
            },
        },
    }

    return web.json_response(response)


async def api_mid360_calibration_handler(
    request: web.Request,
) -> web.Response:
    """Update live MID-360 correction and slicing values."""

    try:
        payload = await request.json()
    except Exception:
        raise web.HTTPBadRequest(
            text="Request body must be valid JSON."
        )

    if not isinstance(payload, dict):
        raise web.HTTPBadRequest(
            text="Calibration payload must be a JSON object."
        )

    updated = mid360_calibration_snapshot()

    numeric_fields = (
        "roll_deg",
        "pitch_deg",
        "yaw_deg",
        "slice_min_z_m",
        "slice_max_z_m",
    )

    for field_name in numeric_fields:
        if field_name not in payload:
            continue

        try:
            value = float(
                payload[field_name]
            )
        except (TypeError, ValueError):
            raise web.HTTPBadRequest(
                text=f"{field_name} must be numeric."
            )

        if not math.isfinite(value):
            raise web.HTTPBadRequest(
                text=f"{field_name} must be finite."
            )

        updated[field_name] = value

    boolean_fields = (
        "raw_view_enabled",
        "ground_plane_visible",
        "hide_below_ground",
        "slice_enabled",
    )

    for field_name in boolean_fields:
        if field_name not in payload:
            continue

        if not isinstance(
            payload[field_name],
            bool,
        ):
            raise web.HTTPBadRequest(
                text=(
                    f"{field_name} must be "
                    "true or false."
                )
            )

        updated[field_name] = payload[
            field_name
        ]

    if (
        updated["slice_min_z_m"]
        >= updated["slice_max_z_m"]
    ):
        raise web.HTTPBadRequest(
            text=(
                "slice_min_z_m must be smaller than "
                "slice_max_z_m."
            )
        )

    with STATE.calibration_lock:
        STATE.mid360_calibration.update(
            updated
        )

    return web.json_response(
        {
            "ok": True,
            "calibration": mid360_calibration_snapshot(),
        }
    )



def message_age_ms(
    timestamp: Optional[float],
) -> Optional[int]:
    """Return age of a monotonic timestamp in milliseconds."""

    if timestamp is None:
        return None

    return int(
        (time.monotonic() - timestamp) * 1000
    )


async def api_status_handler(
    request: web.Request,
) -> web.Response:
    """Return runtime state for dashboard diagnostics."""

    del request

    with STATE.imu_lock:
        imu_sample = STATE.latest_imu

    response = {
        "server": {
            "status": "running",
            "port": configured_server_port(),
        },

        "ros": {
            "node": "unitree_dashboard",
            "running": STATE.ros_node is not None,
        },

        "cloud": {
            "enabled": bool(
                CONFIG["streams"]["cloud"]["enabled"]
            ),
            "topic": CONFIG["streams"]["cloud"]["ros_topic"],
            "receivedFrames": STATE.cloud_received_count,
            "dataAgeMs": message_age_ms(
                STATE.cloud_last_received_monotonic
            ),
            "connectedClients": len(
                STATE.cloud_clients
            ),
        },

        "imu": {
            "enabled": bool(
                CONFIG["streams"]["imu"]["enabled"]
            ),
            "topic": CONFIG["streams"]["imu"]["ros_topic"],
            "receivedFrames": STATE.imu_received_count,
            "dataAgeMs": message_age_ms(
                STATE.imu_last_received_monotonic
            ),
            "sample": imu_sample,
        },

        "utlidar": {
            "enabled": bool(
                CONFIG["streams"]["utlidar"]["enabled"]
            ),
            "topic": CONFIG["streams"]["utlidar"]["ros_topic"],
            "receivedFrames": STATE.utlidar_received_count,
            "dataAgeMs": message_age_ms(
                STATE.utlidar_last_received_monotonic
            ),
            "connectedClients": len(
                STATE.utlidar_clients
            ),
        },

        "utlidarRaw": {
            "enabled": bool(
                CONFIG["streams"]["utlidar_raw"]["enabled"]
            ),
            "topic": CONFIG["streams"]["utlidar_raw"]["ros_topic"],
            "receivedFrames": STATE.utlidar_raw_received_count,
            "dataAgeMs": message_age_ms(
                STATE.utlidar_raw_last_received_monotonic
            ),
            "connectedClients": len(
                STATE.utlidar_raw_clients
            ),
        },

        "scan": {
            "enabled": bool(
                CONFIG["streams"]["scan"]["enabled"]
            ),
            "topic": CONFIG["streams"]["scan"]["ros_topic"],
            "receivedFrames": STATE.scan_received_count,
            "dataAgeMs": message_age_ms(
                STATE.scan_last_received_monotonic
            ),
            "connectedClients": len(
                STATE.scan_clients
            ),
        },

        "detections": {
            "enabled": bool(
                CONFIG["streams"]["drow3"]["enabled"]
            ),
            "topic": CONFIG["streams"]["drow3"]["ros_topic"],
            "receivedFrames": STATE.detection_received_count,
            "dataAgeMs": message_age_ms(
                STATE.detection_last_received_monotonic
            ),
            "connectedClients": len(
                STATE.detection_clients
            ),
        },
    }

    return web.json_response(response)


# =============================================================================
# Static frontend
# =============================================================================

async def index_handler(
    request: web.Request,
) -> web.FileResponse:
    web_directory = Path(
        request.app["web_directory"]
    )

    return web.FileResponse(
        web_directory / "index.html"
    )


# =============================================================================
# Application lifecycle
# =============================================================================

async def application_startup(
    application: web.Application,
) -> None:
    STATE.event_loop = asyncio.get_running_loop()

    STATE.cloud_event = asyncio.Event()
    STATE.utlidar_event = asyncio.Event()
    STATE.utlidar_raw_event = asyncio.Event()
    STATE.scan_event = asyncio.Event()
    STATE.detection_event = asyncio.Event()

    if CONFIG["streams"]["cloud"].get("enabled", False):
        application["cloud_broadcast_task"] = asyncio.create_task(
            cloud_broadcast_loop(application)
        )

    if CONFIG["streams"]["utlidar"].get("enabled", False):
        application["utlidar_broadcast_task"] = asyncio.create_task(
            utlidar_broadcast_loop(application)
        )

    if CONFIG["streams"]["utlidar_raw"].get("enabled", False):
        application["utlidar_raw_broadcast_task"] = asyncio.create_task(
            utlidar_raw_broadcast_loop(application)
        )

    if CONFIG["streams"]["scan"].get("enabled", False):
        application["scan_broadcast_task"] = asyncio.create_task(
            scan_broadcast_loop(application)
        )

    if CONFIG["streams"]["drow3"].get("enabled", False):
        application["detection_broadcast_task"] = asyncio.create_task(
            detection_broadcast_loop(application)
        )

    STATE.ros_thread = threading.Thread(
        target=ros_thread_main,
        daemon=True,
        name="dashboard-ros-thread",
    )

    STATE.ros_thread.start()


async def close_websocket_clients() -> None:
    cloud_clients = tuple(
        STATE.cloud_clients
    )

    utlidar_clients = tuple(
        STATE.utlidar_clients
    )

    utlidar_raw_clients = tuple(
        STATE.utlidar_raw_clients
    )

    scan_clients = tuple(
        STATE.scan_clients
    )

    detection_clients = tuple(
        STATE.detection_clients
    )

    all_clients = (
        *cloud_clients,
        *utlidar_clients,
        *utlidar_raw_clients,
        *scan_clients,
        *detection_clients,
    )

    await asyncio.gather(
        *(
            websocket.close(
                code=1001,
                message=b"Server shutting down",
            )
            for websocket in all_clients
        ),
        return_exceptions=True,
    )

    STATE.cloud_clients.clear()
    STATE.utlidar_clients.clear()
    STATE.utlidar_raw_clients.clear()
    STATE.scan_clients.clear()
    STATE.detection_clients.clear()


async def application_cleanup(
    application: web.Application,
) -> None:
    await close_websocket_clients()

    task_names = (
        "cloud_broadcast_task",
        "utlidar_broadcast_task",
        "utlidar_raw_broadcast_task",
        "scan_broadcast_task",
        "detection_broadcast_task",
    )

    for task_name in task_names:
        task = application.get(
            task_name
        )

        if task is None:
            continue

        task.cancel()

        try:
            await task
        except asyncio.CancelledError:
            pass

    if rclpy.ok():
        try:
            rclpy.shutdown()
        except Exception:
            pass

    if STATE.ros_thread is not None:
        STATE.ros_thread.join(
            timeout=3.0
        )


# =============================================================================
# aiohttp application
# =============================================================================

def create_application() -> web.Application:
    web_directory_setting = CONFIG["server"]["web_directory"]

    web_directory = (
        SCRIPT_DIRECTORY /
        str(web_directory_setting)
    ).resolve()

    if not web_directory.is_dir():
        raise FileNotFoundError(
            f"Web directory does not exist: {web_directory}"
        )

    application = web.Application(
        client_max_size=0
    )

    application["web_directory"] = str(
        web_directory
    )

    # Main page and API routes.
    application.router.add_get(
        "/",
        index_handler,
    )

    application.router.add_get(
        "/api/config",
        api_config_handler,
    )

    application.router.add_get(
        "/api/status",
        api_status_handler,
    )

    application.router.add_post(
        "/api/mid360/calibration",
        api_mid360_calibration_handler,
    )

    # Stream WebSocket routes.
    if CONFIG["streams"]["cloud"].get("enabled", False):
        application.router.add_get(
            str(
                CONFIG["streams"]["cloud"]["websocket_path"]
            ),
            cloud_websocket_handler,
        )

    if CONFIG["streams"]["utlidar"].get("enabled", False):
        application.router.add_get(
            str(
                CONFIG["streams"]["utlidar"]["websocket_path"]
            ),
            utlidar_websocket_handler,
        )

    if CONFIG["streams"]["utlidar_raw"].get("enabled", False):
        application.router.add_get(
            str(
                CONFIG["streams"]["utlidar_raw"]["websocket_path"]
            ),
            utlidar_raw_websocket_handler,
        )

    if CONFIG["streams"]["scan"].get("enabled", False):
        application.router.add_get(
            str(
                CONFIG["streams"]["scan"]["websocket_path"]
            ),
            scan_websocket_handler,
        )

    if CONFIG["streams"]["drow3"].get("enabled", False):
        application.router.add_get(
            str(
                CONFIG["streams"]["drow3"]["websocket_path"]
            ),
            detection_websocket_handler,
        )

    # Static frontend assets.
    application.router.add_static(
        "/css/",
        path=web_directory / "css",
        show_index=False,
    )

    application.router.add_static(
        "/js/",
        path=web_directory / "js",
        show_index=False,
    )

    application.on_startup.append(
        application_startup
    )

    application.on_cleanup.append(
        application_cleanup
    )

    return application


def main() -> None:
    application = create_application()

    host = configured_server_host()
    port = configured_server_port()

    print(
        f"Unified dashboard: http://{host}:{port}",
        flush=True,
    )

    if CONFIG["streams"]["cloud"].get("enabled", False):
        print(
            f"Cloud WebSocket: ws://{host}:{port}"
            f"{CONFIG['streams']['cloud']['websocket_path']}",
            flush=True,
        )

    if CONFIG["streams"]["utlidar"].get("enabled", False):
        print(
            f"Unitree chin LiDAR WebSocket: ws://{host}:{port}"
            f"{CONFIG['streams']['utlidar']['websocket_path']}",
            flush=True,
        )

    if CONFIG["streams"]["utlidar_raw"].get("enabled", False):
        print(
            f"Unitree raw chin LiDAR WebSocket: ws://{host}:{port}"
            f"{CONFIG['streams']['utlidar_raw']['websocket_path']}",
            flush=True,
        )

    if CONFIG["streams"]["scan"].get("enabled", False):
        print(
            f"Scan WebSocket: ws://{host}:{port}"
            f"{CONFIG['streams']['scan']['websocket_path']}",
            flush=True,
        )

    if CONFIG["streams"]["drow3"].get("enabled", False):
        print(
            f"Detection WebSocket: ws://{host}:{port}"
            f"{CONFIG['streams']['drow3']['websocket_path']}",
            flush=True,
        )

    web.run_app(
        application,
        host=host,
        port=port,
        print=None,
    )


if __name__ == "__main__":
    main()