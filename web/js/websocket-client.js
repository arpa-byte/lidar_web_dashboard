"use strict";

export class ReconnectingWebSocketClient {
  constructor({
    url,
    reconnectDelayMs = 2000,
    binaryType = null,
    onOpen = null,
    onMessage = null,
    onError = null,
    onClose = null
  }) {
    if (!url) {
      throw new Error(
        "WebSocket URL is required."
      );
    }

    this.url = url;
    this.reconnectDelayMs =
      reconnectDelayMs;

    this.binaryType = binaryType;

    this.onOpenCallback = onOpen;
    this.onMessageCallback = onMessage;
    this.onErrorCallback = onError;
    this.onCloseCallback = onClose;

    this.socket = null;
    this.reconnectTimer = null;
    this.stopped = false;
  }

  connect() {
    if (this.stopped) {
      return;
    }

    if (
      this.socket &&
      (
        this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING
      )
    ) {
      return;
    }

    clearTimeout(this.reconnectTimer);

    this.socket = new WebSocket(this.url);

    if (this.binaryType) {
      this.socket.binaryType =
        this.binaryType;
    }

    this.socket.onopen = event => {
      this.onOpenCallback?.(
        event,
        this
      );
    };

    this.socket.onmessage = event => {
      this.onMessageCallback?.(
        event,
        this
      );
    };

    this.socket.onerror = event => {
      this.onErrorCallback?.(
        event,
        this
      );
    };

    this.socket.onclose = event => {
      this.socket = null;

      this.onCloseCallback?.(
        event,
        this
      );

      if (!this.stopped) {
        this.reconnectTimer =
          window.setTimeout(
            () => this.connect(),
            this.reconnectDelayMs
          );
      }
    };
  }

  disconnect() {
    this.stopped = true;

    clearTimeout(this.reconnectTimer);

    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }

  reconnect() {
    this.disconnect();

    this.stopped = false;

    this.connect();
  }

  isOpen() {
    return (
      this.socket?.readyState ===
      WebSocket.OPEN
    );
  }

  getState() {
    if (!this.socket) {
      return WebSocket.CLOSED;
    }

    return this.socket.readyState;
  }
}