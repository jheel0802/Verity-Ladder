from abc import ABC, abstractmethod
from math import ceil
from typing import List, Tuple


class Channel(ABC):
    """Abstract base class for notification channels."""

    name: str = ""

    @abstractmethod
    def send(self, recipient: str, text: str) -> None:
        """Send a message to the recipient."""
        raise NotImplementedError


class EmailChannel(Channel):
    """Simple in‑memory email channel."""

    name = "email"

    def __init__(self):
        self.outbox: List[Tuple[str, str]] = []

    def send(self, recipient: str, text: str) -> None:
        self.outbox.append((recipient, text))


class SmsChannel(Channel):
    """SMS channel that splits long messages into 160‑char parts."""

    name = "sms"
    _MAX_LEN = 160

    def __init__(self):
        self.outbox: List[Tuple[str, str]] = []

    def _split(self, text: str) -> List[str]:
        if len(text) <= self._MAX_LEN:
            return [text]

        # Determine number of parts taking the prefix into account.
        # We'll iterate until the count stabilises.
        parts = 1
        while True:
            prefix_len = len(f"({parts}/{parts}) ")
            chunk = self._MAX_LEN - prefix_len
            needed = ceil(len(text) / chunk)
            if needed == parts:
                break
            parts = needed

        prefix_len = len(f"({parts}/{parts}) ")
        chunk = self._MAX_LEN - prefix_len
        segments = [
            text[i : i + chunk] for i in range(0, len(text), chunk)
        ]
        return [
            f"({i+1}/{parts}) {seg}" for i, seg in enumerate(segments)
        ]

    def send(self, recipient: str, text: str) -> None:
        for part in self._split(text):
            self.outbox.append((recipient, part))
