"""Delivery channel implementations."""

from abc import ABC, abstractmethod


class Channel(ABC):
    """Base class for notification delivery channels."""

    name = ""

    @abstractmethod
    def send(self, recipient, text):
        """Send text to a recipient."""


class EmailChannel(Channel):
    """In-memory email delivery channel."""

    name = "email"

    def __init__(self):
        self.outbox = []

    def send(self, recipient, text):
        self.outbox.append((recipient, text))


class SmsChannel(Channel):
    """In-memory SMS delivery channel with 160-character message parts."""

    name = "sms"

    def __init__(self):
        self.outbox = []

    def send(self, recipient, text):
        if len(text) <= 160:
            self.outbox.append((recipient, text))
            return

        part_count = 2
        while True:
            parts = self._split_parts(text, part_count)
            if len(parts) == part_count:
                break
            part_count += 1

        for part in parts:
            self.outbox.append((recipient, part))

    @staticmethod
    def _split_parts(text, part_count):
        parts = []
        position = 0

        for number in range(1, part_count + 1):
            prefix = f"({number}/{part_count}) "
            capacity = 160 - len(prefix)
            chunk = text[position : position + capacity]

            if not chunk:
                break

            parts.append(prefix + chunk)
            position += len(chunk)

            if position == len(text):
                break

        return parts
