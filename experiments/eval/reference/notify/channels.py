from abc import ABC, abstractmethod
class Channel(ABC):
    name = "channel"
    @abstractmethod
    def send(self, recipient, text): ...
class EmailChannel(Channel):
    name = "email"
    def __init__(self): self.outbox = []
    def send(self, recipient, text): self.outbox.append((recipient, text))
class SmsChannel(Channel):
    name = "sms"
    def __init__(self): self.outbox = []
    def send(self, recipient, text):
        if len(text) <= 160:
            self.outbox.append((recipient, text)); return
        n = 1
        while True:
            parts, pos = [], 0
            for i in range(1, n + 1):
                room = 160 - len(f"({i}/{n}) ")
                parts.append(text[pos:pos + room]); pos += room
            if pos >= len(text): break
            n += 1
        parts = [p for p in parts]
        for i, p in enumerate(parts, 1):
            self.outbox.append((recipient, f"({i}/{n}) {p}"))
