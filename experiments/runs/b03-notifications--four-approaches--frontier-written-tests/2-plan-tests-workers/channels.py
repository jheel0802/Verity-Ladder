from abc import ABC, abstractmethod
from typing import Any, List, Tuple

class Channel(ABC):
    """Abstract base class for notification channels."""
    name: str

    @abstractmethod
    def send(self, recipient: Any, text: str) -> None:
        """Send a message to ``recipient``."""
        ...

class EmailChannel(Channel):
    name = "email"

    def __init__(self, outbox: List[Tuple[Any, str]] | None = None) -> None:
        self.outbox = outbox if outbox is not None else []

    def send(self, recipient: Any, text: str) -> None:
        self.outbox.append((recipient, text))

class SmsChannel(Channel):
    name = "sms"

    def __init__(self, outbox: List[Tuple[Any, str]] | None = None) -> None:
        self.outbox = outbox if outbox is not None else []

    def send(self, recipient: Any, text: str) -> None:
        if len(text) <= 160:
            self.outbox.append((recipient, text))
            return

        # Determine number of parts needed, accounting for prefix length.
        # Prefix format: "(i/n) " where i and n are decimal numbers.
        total_len = len(text)
        n = 1
        while True:
            max_prefix_len = len(f"({n}/{n}) ")
            chunk_len = 160 - max_prefix_len
            if chunk_len <= 0:
                raise ValueError("Message too long to fit into SMS parts.")
            needed = (total_len + chunk_len - 1) // chunk_len
            if needed == n:
                break
            n = needed

        max_prefix_len = len(f"({n}/{n}) ")
        chunk_len = 160 - max_prefix_len
        start = 0
        for i in range(1, n + 1):
            part = text[start:start + chunk_len]
            start += chunk_len
            prefixed = f"({i}/{n}) {part}"
            self.outbox.append((recipient, prefixed))
