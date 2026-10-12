"""Notification delivery channels."""

from abc import ABC, abstractmethod


class Channel(ABC):
    """Base class for notification delivery channels."""

    name = "channel"

    def __init__(self) -> None:
        self.outbox: list[tuple[object, str]] = []

    @abstractmethod
    def send(self, recipient: object, text: str) -> None:
        """Send text to a recipient."""


class EmailChannel(Channel):
    """An in-memory email channel."""

    name = "email"

    def send(self, recipient: object, text: str) -> None:
        self.outbox.append((recipient, text))


class SmsChannel(Channel):
    """An in-memory SMS channel with 160-character message parts."""

    name = "sms"
    max_length = 160

    def send(self, recipient: object, text: str) -> None:
        if len(text) <= self.max_length:
            self.outbox.append((recipient, text))
            return

        part_count = 1
        while True:
            prefix_length = len(f"({part_count}/{part_count}) ")
            part_size = self.max_length - prefix_length
            required_parts = (len(text) + part_size - 1) // part_size

            if required_parts <= part_count:
                break

            part_count = required_parts

        for part_number in range(1, part_count + 1):
            start = (part_number - 1) * part_size
            part = text[start : start + part_size]
            self.outbox.append(
                (recipient, f"({part_number}/{part_count}) {part}")
            )
