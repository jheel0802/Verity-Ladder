# Plan written with the tests

By openai (gpt-5.6-terra), 527 tokens in, 6060 out.

```
templates.py imports `Any, Mapping` from typing; `class MissingField(KeyError):` identifies an unavailable placeholder name.
templates.py: `def render(template: str, context: Mapping[str, Any]) -> str` replaces each `{name}` with `str(context[name])`; unknown names raise `MissingField(name)`, and `{{`/`}}` produce literal braces.
channels.py imports `ABC, abstractmethod` and `Any`; `class Channel(ABC):` is abstract and declares `name: str`.
channels.py: `def Channel.send(self, recipient: Any, text: str) -> None` is abstract; direct `Channel()` construction raises `TypeError`.
channels.py: `class EmailChannel(Channel):` has `name = "email"` and an exposed `outbox` list.
channels.py: `def EmailChannel.__init__(self, outbox: list[tuple[Any, str]] | None = None) -> None` uses the supplied list or a new empty list.
channels.py: `def EmailChannel.send(self, recipient: Any, text: str) -> None` appends exactly `(recipient, text)` once.
channels.py: `class SmsChannel(Channel):` has `name = "sms"` and an exposed `outbox` list.
channels.py: `def SmsChannel.__init__(self, outbox: list[tuple[Any, str]] | None = None) -> None` uses the supplied list or a new empty list.
channels.py: `def SmsChannel.send(self, recipient: Any, text: str) -> None` appends one tuple if text is at most 160 chars; longer text is losslessly chunked into ordered `"(i/n) " + chunk` tuples, each at most 160 chars including its prefix.
preferences.py imports `datetime`; `class PreferenceStore:` stores state independently per user and channel name.
preferences.py: `def PreferenceStore.set_opt_out(self, user: Any, channel: str, opted_out: bool = True) -> None` sets or removes that user's opt-out for that channel.
preferences.py: `def PreferenceStore.is_opted_out(self, user: Any, channel: str) -> bool` returns false for users/channels without a setting.
preferences.py: `def PreferenceStore.set_quiet_hours(self, user: Any, start_hour: int, end_hour: int) -> None` stores inclusive-start/exclusive-end local clock hours; invalid hours raise `ValueError`, wrapping ranges span midnight, and equal hours mean quiet all day.
preferences.py: `def PreferenceStore.is_quiet(self, user: Any, now: datetime) -> bool` returns false when no quiet hours exist and otherwise applies those hour rules.
dispatcher.py imports `Any, Callable, Iterable, Mapping`, `datetime`, `Channel`, `PreferenceStore`, and `render`.
dispatcher.py: `class Dispatcher:` exposes `failures`, a list of `(user, channel_name, text, exception)` tuples, and a pending queue.
dispatcher.py: `def Dispatcher.__init__(self, channels: Mapping[str, Channel], preferences: PreferenceStore, clock: Callable[[], datetime]) -> None` saves configured channels; all time checks must use only `clock()`, never real time.
dispatcher.py: `def Dispatcher.dispatch(self, user: Any, template: str, context: Mapping[str, Any], channels: Iterable[str] | None = None) -> None` renders exactly once, sends to configured selected names (or all), skips opted-out names, queues eligible sends during quiet hours, and raises `KeyError` for an unknown selected name.
dispatcher.py: dispatch drops the same user/text when its prior accepted dispatch was less than 10 minutes ago; exactly 10 minutes is allowed, and a held message remains eligible to flush.
dispatcher.py: each actual channel send gets exactly three total attempts (initial attempt plus two retries); after three failures it appends one failures tuple and continues other channels.
dispatcher.py: `def Dispatcher.flush_pending(self) -> None` retains messages still in quiet hours and sends each queued channel once quiet hours end, using the same retry/failure rules.
__init__.py imports and re-exports `MissingField, render, Channel, EmailChannel, SmsChannel, PreferenceStore, Dispatcher` from the sibling modules.
```
