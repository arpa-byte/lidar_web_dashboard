#!/usr/bin/env python3

import asyncio
import threading
from typing import Optional, Set

import numpy as np
import rclpy
from rclpy.node import Node
from sensor_msgs.msg import PointCloud2
import sensor_msgs_py.point_cloud2 as pc2
import websockets
from websockets.server import WebSocketServerProtocol


HOST = "0.0.0.0"
PORT = 8765

# Maximum outgoing cloud rate.
STREAM_FPS = 15.0

clients: Set[WebSocketServerProtocol] = set()

asyncio_loop: Optional[asyncio.AbstractEventLoop] = None
new_frame_event: Optional[asyncio.Event] = None

latest_frame: Optional[bytes] = None
latest_frame_lock = threading.Lock()


def point_cloud_to_z_up(msg: PointCloud2) -> Optional[bytes]:
    """Convert a ROS PointCloud2 message to packed XYZ float32 data."""

    points = pc2.read_points(
        msg,
        field_names=("x", "y", "z"),
        skip_nans=True
    )

    if points.size == 0:
        return None

    x = np.asarray(points["x"], dtype=np.float32)
    y = np.asarray(points["y"], dtype=np.float32)
    z = np.asarray(points["z"], dtype=np.float32)

    output = np.empty((x.shape[0], 3), dtype=np.float32)

    # Viewer coordinates:
    # ROS/Livox x -> viewer x
    # ROS/Livox z -> viewer y
    # ROS/Livox -y -> viewer z
    output[:, 0] = x
    output[:, 1] = z
    output[:, 2] = -y

    return output.tobytes()


class LivoxWebSocketBridge(Node):
    def __init__(self) -> None:
        super().__init__("livox_ws_bridge")

        self.subscription = self.create_subscription(
            PointCloud2,
            "/livox/lidar",
            self.point_cloud_callback,
            10
        )

        self.received_frames = 0

        self.get_logger().info(
            "Subscribed to /livox/lidar"
        )

    def point_cloud_callback(self, msg: PointCloud2) -> None:
        global latest_frame

        data = point_cloud_to_z_up(msg)

        if data is None:
            return

        with latest_frame_lock:
            latest_frame = data

        self.received_frames += 1

        if (
            asyncio_loop is not None
            and new_frame_event is not None
            and clients
        ):
            asyncio_loop.call_soon_threadsafe(new_frame_event.set)


async def client_handler(
    websocket: WebSocketServerProtocol
) -> None:
    remote = websocket.remote_address

    clients.add(websocket)
    print(f"Client connected: {remote}; clients={len(clients)}")

    try:
        await websocket.wait_closed()
    finally:
        clients.discard(websocket)
        print(f"Client disconnected: {remote}; clients={len(clients)}")


async def send_to_client(
    websocket: WebSocketServerProtocol,
    data: bytes
) -> None:
    try:
        await websocket.send(data)
    except Exception:
        clients.discard(websocket)


async def broadcast_loop() -> None:
    assert new_frame_event is not None

    minimum_period = 1.0 / STREAM_FPS
    loop = asyncio.get_running_loop()
    last_send_time = 0.0

    while True:
        await new_frame_event.wait()
        new_frame_event.clear()

        now = loop.time()
        remaining = minimum_period - (now - last_send_time)

        if remaining > 0:
            await asyncio.sleep(remaining)

        with latest_frame_lock:
            data = latest_frame

        if data is None or not clients:
            continue

        current_clients = tuple(clients)

        await asyncio.gather(
            *(
                send_to_client(websocket, data)
                for websocket in current_clients
            ),
            return_exceptions=True
        )

        last_send_time = loop.time()


async def websocket_main() -> None:
    global new_frame_event

    new_frame_event = asyncio.Event()

    async with websockets.serve(
        client_handler,
        HOST,
        PORT,
        max_size=None,
        compression=None,
        ping_interval=20,
        ping_timeout=20
    ):
        print(f"LiDAR WebSocket listening on ws://{HOST}:{PORT}")

        await broadcast_loop()


def ros_main() -> None:
    rclpy.init()

    node = LivoxWebSocketBridge()

    try:
        rclpy.spin(node)
    finally:
        node.destroy_node()
        rclpy.shutdown()


def main() -> None:
    global asyncio_loop

    ros_thread = threading.Thread(
        target=ros_main,
        daemon=True,
        name="ros2-thread"
    )
    ros_thread.start()

    asyncio_loop = asyncio.new_event_loop()
    asyncio.set_event_loop(asyncio_loop)

    try:
        asyncio_loop.run_until_complete(websocket_main())
    except KeyboardInterrupt:
        pass
    finally:
        asyncio_loop.close()


if __name__ == "__main__":
    main()