from abc import ABC, abstractmethod
from typing import List, Tuple


class Channel(ABC):
    @abstractmethod
    def send(self, recipient: str, text: str) -> None:
        """Send a message to the recipient."""
        raise NotImplementedError


class EmailChannel(Channel):
    outbox: List[Tuple[str, str]] = []

    def send(self, recipient: str, text: str) -> None:
        EmailChannel.outbox.append((recipient, text))


class SmsChannel(Channel):
    outbox: List[Tuple[str, str]] = []

    def send(self, recipient: str, text: str) -> None:
        # Split if longer than 160 chars, counting prefix
        if len(text) <= 160:
            SmsChannel.outbox.append((recipient, text))
            return

        # Initial split assuming max prefix length of 6 ("(1/1) ")
        max_chunk = 160 - 6
        raw_parts = [text[i:i + max_chunk] for i in range(0, len(text), max_chunk)]
        total = len(raw_parts)
        for idx, part in enumerate(raw_parts, 1):
            prefix = f"({idx}/{total}) "
            SmsChannel.outbox.append((recipient, prefix + part))
