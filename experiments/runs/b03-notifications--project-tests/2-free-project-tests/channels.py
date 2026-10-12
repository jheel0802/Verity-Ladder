from abc import ABC, abstractmethod


class Channel(ABC):
    """Abstract base class for notification channels."""

    name: str = ""

    @abstractmethod
    def send(self, recipient: str, text: str):
        """Send a message to ``recipient``."""
        raise NotImplementedError


class EmailChannel(Channel):
    """In‑memory email channel."""

    name = "email"

    def __init__(self):
        self.outbox = []  # List[Tuple[recipient, text]]

    def send(self, recipient: str, text: str):
        self.outbox.append((recipient, text))


class SmsChannel(Channel):
    """In‑memory SMS channel with simple 160‑char splitting."""

    name = "sms"
    _MAX_LEN = 160

    def __init__(self):
        self.outbox = []  # List[Tuple[recipient, text]]

    def send(self, recipient: str, text: str):
        if len(text) <= self._MAX_LEN:
            self.outbox.append((recipient, text))
            return

        # Split into chunks; add a prefix "(i/n) " to each part.
        # Prefix length is counted toward the 160‑char limit.
        raw_chunks = [text[i:i + self._MAX_LEN] for i in range(0, len(text), self._MAX_LEN)]
        total = len(raw_chunks)
        for i, chunk in enumerate(raw_chunks, 1):
            prefix = f"({i}/{total}) "
            # Ensure the whole part fits within the limit.
            if len(prefix) + len(chunk) > self._MAX_LEN:
                chunk = chunk[: self._MAX_LEN - len(prefix)]
            self.outbox.append((recipient, prefix + chunk))
