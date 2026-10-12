from abc import ABC, abstractmethod


class Channel(ABC):
    """Abstract base class for notification channels."""

    @abstractmethod
    def send(self, recipient, text):
        """Send ``text`` to ``recipient``. Implementations may raise exceptions on failure."""
        raise NotImplementedError


class EmailChannel(Channel):
    """Simple email channel that records sent messages in an in‑memory outbox."""

    name = "email"

    def __init__(self):
        self.outbox = []  # List of (recipient, text) tuples

    def send(self, recipient, text):
        self.outbox.append((recipient, text))


class SmsChannel(Channel):
    """SMS channel that splits long messages into 160‑character parts with a prefix."""

    name = "sms"
    _MAX_LEN = 160
    _PREFIX_TEMPLATE = "({}/{}) "

    def __init__(self):
        self.outbox = []  # List of (recipient, text) tuples

    def send(self, recipient, text):
        if len(text) <= self._MAX_LEN:
            self.outbox.append((recipient, text))
            return

        # Determine payload size assuming a single‑digit part count (common case)
        # Prefix length for "(1/1) " is 6 characters.
        prefix_len = len(self._PREFIX_TEMPLATE.format(1, 1))
        max_body = self._MAX_LEN - prefix_len

        parts = [text[i:i + max_body] for i in range(0, len(text), max_body)]
        total = len(parts)
        for idx, part in enumerate(parts, 1):
            prefix = self._PREFIX_TEMPLATE.format(idx, total)
            self.outbox.append((recipient, prefix + part))
