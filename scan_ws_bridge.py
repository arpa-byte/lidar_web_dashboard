#!/usr/bin/env python3

import asyncio
import json
import math
import threading
from typing import Any, Optional, Set

import rclpy
from rclpy.executors import ExternalShutdownException
from rclpy.node import Node
from rclpy.qos import QoSProfile, QoSHistoryPolicy, QoSReliabilityPolicy
from sensor_msgs.msg import LaserScan
import websockets


HOST = "0.0.0.0"
PORT = 8766

SCAN_TOPIC = "/lidar/human_scan"
STREAM_FPS = 15.0


clients: Set[Any] = set()

asyncio_loop: Optional[asyncio.AbstractEventLoop] = None
new_scan_event: Optional[asyncio.Event] = None

latest_scan: Optional[str] = None
latest_scan_lock = threading.Lock()


class LaserScanWebSocketBridge(Node):
    def __init__(self) -> None:
        super().__init__("scan_ws_bridge")

        qos_profile = QoSProfile(
            history=QoSHistoryPolicy.KEEP_LAST,
            depth=10,
            reliability=QoSReliabilityPolicy.BEST_EFFORT,
        )

        self.subscription = self.create_subscription(
            LaserScan,
            SCAN_TOPIC,
            self.scan_callback,
            qos_profile,
        )

        self.get_logger().info(
            f"Subscribed to {SCAN_TOPIC}"
        )

    def scan_callback(self, msg: LaserScan) -> None:
        global latest_scan

        points = []

        angle = float(msg.angle_min)

        for scan_range in msg.ranges:
            current_range = float(scan_range)

            if (
                math.isfinite(current_range)
                and current_range >= msg.range_min
                and current_range <= msg.range_max
            ):
                x = current_range * math.cos(angle)
                y = current_range * math.sin(angle)

                points.append([x, y])

            angle += float(msg.angle_increment)

        payload = {
            "type": "laser_scan",
            "topic": SCAN_TOPIC,
            "frame_id": msg.header.frame_id,
            "stamp": {
                "sec": msg.header.stamp.sec,
                "nanosec": msg.header.stamp.nanosec,
            },
            "angle_min": float(msg.angle_min),
            "angle_max": float(msg.angle_max),
            "angle_increment": float(msg.angle_increment),
            "range_min": float(msg.range_min),
            "range_max": float(msg.range_max),
            "beam_count": len(msg.ranges),
            "valid_point_count": len(points),
            "points": points,
        }

        encoded_payload = json.dumps(
            payload,
            separators=(",", ":"),
        )

        with latest_scan_lock:
            latest_scan = encoded_payload

        if (
            asyncio_loop is not None
            and new_scan_event is not None
            and clients
        ):
            asyncio_loop.call_soon_threadsafe(
                new_scan_event.set
            )


async def client_handler(websocket: Any) -> None:
    remote = websocket.remote_address

    clients.add(websocket)

    print(
        f"Scan client connected: {remote}; "
        f"clients={len(clients)}"
    )

    try:
        await websocket.wait_closed()
    finally:
        clients.discard(websocket)

        print(
            f"Scan client disconnected: {remote}; "
            f"clients={len(clients)}"
        )


async def send_to_client(
    websocket: Any,
    data: str,
) -> None:
    try:
        await websocket.send(data)
    except Exception:
        clients.discard(websocket)


async def broadcast_loop() -> None:
    assert new_scan_event is not None

    minimum_period = 1.0 / STREAM_FPS
    event_loop = asyncio.get_running_loop()
    last_send_time = 0.0

    while True:
        await new_scan_event.wait()
        new_scan_event.clear()

        now = event_loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with latest_scan_lock:
            data = latest_scan

        if data is None or not clients:
            continue

        current_clients = tuple(clients)

        await asyncio.gather(
            *(
                send_to_client(websocket, data)
                for websocket in current_clients
            ),
            return_exceptions=True,
        )

        last_send_time = event_loop.time()


async def websocket_main() -> None:
    global new_scan_event

    new_scan_event = asyncio.Event()

    async with websockets.serve(
        client_handler,
        HOST,
        PORT,
        max_size=None,
        compression=None,
        ping_interval=20,
        ping_timeout=20,
    ):
        print(
            f"LaserScan WebSocket listening on "
            f"ws://{HOST}:{PORT}"
        )

        await broadcast_loop()


def ros_main() -> None:
    rclpy.init()

    node = LaserScanWebSocketBridge()

    try:
        rclpy.spin(node)
    except ExternalShutdownException:
        pass
    finally:
        node.destroy_node()
        try:
            rclpy.shutdown()
        except Exception:
            pass


def main() -> None:
    global asyncio_loop

    ros_thread = threading.Thread(
        target=ros_main,
        daemon=True,
        name="ros2-scan-thread",
    )
    ros_thread.start()

    asyncio_loop = asyncio.new_event_loop()
    asyncio.set_event_loop(asyncio_loop)

    try:
        asyncio_loop.run_until_complete(
            websocket_main()
        )
    except KeyboardInterrupt:
        pass
    finally:
        asyncio_loop.close()


if __name__ == "__main__":
    main()