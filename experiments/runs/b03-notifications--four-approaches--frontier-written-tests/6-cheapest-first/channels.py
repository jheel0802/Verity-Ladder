from abc import ABC, abstractmethod
from typing import List, Tuple


class Channel(ABC):
    """Abstract base class for notification channels."""

    @abstractmethod
    def send(self, recipient: str, text: str) -> None:
        """Send ``text`` to ``recipient``."""
        raise NotImplementedError


class EmailChannel(Channel):
    """In‑memory email channel."""

    outbox: List[Tuple[str, str]] = []

    def send(self, recipient: str, text: str) -> None:
        self.outbox.append((recipient, text))


class SmsChannel(Channel):
    """In‑memory SMS channel that splits long messages."""

    outbox: List[Tuple[str, str]] = []

    MAX_LEN = 160

    def send(self, recipient: str, text: str) -> None:
        # Determine the worst‑case prefix length based on total parts
        # We'll split using a provisional max payload and then adjust.
        parts = self._split(text)
        for part in parts:
            self.outbox.append((recipient, part))

    def _split(self, text: str) -> List[str]:
        # First split with a generous payload, then recompute exact prefix length.
        provisional_payload = self.MAX_LEN - len("(1/1) ")
        raw_parts = [text[i : i + provisional_payload] for i in range(0, len(text), provisional_payload)]
        total = len(raw_parts)

        # Re‑calculate payload size using the longest possible prefix.
        max_prefix_len = len(f"({total}/{total}) ")
        payload_len = self.MAX_LEN - max_prefix_len

        # Re‑split with the accurate payload length.
        raw_parts = [text[i : i + payload_len] for i in range(0, len(text), payload_len)]
        total = len(raw_parts)

        parts = []
        for idx, chunk in enumerate(raw_parts, start=1):
            prefix = f"({idx}/{total}) "
            parts.append(prefix + chunk)
        return parts
