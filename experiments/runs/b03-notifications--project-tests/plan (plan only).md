# Plan only (no tests)

By openai (gpt-5.6-terra), 1198 tokens in, 3157 out.

```
notify/templates.py
- Imports: none.
- class MissingField(KeyError): raised when a `{name}` placeholder has no key in context; exposes the missing field name as its KeyError argument.
- def render(template, context): returns template with `{name}` replaced by `str(context[name])`; `{{`/`}}` become literal braces, missing names raise MissingField, and malformed/unmatched braces raise ValueError.

notify/channels.py
- Imports: ABC and abstractmethod from abc.
- class Channel(ABC): abstract notification transport base class; subclasses must provide a channel name and send implementation.
- def Channel.send(self, recipient, text): abstract method that delivers text to recipient; implementations return None or raise their delivery error.
- class EmailChannel(Channel): channel with `name = "email"` and an in-memory delivery history.
- def EmailChannel.__init__(self): initializes `self.outbox` as an empty list of `(recipient, text)` tuples.
- def EmailChannel.send(self, recipient, text): appends exactly one `(recipient, text)` tuple, including empty text.
- class SmsChannel(Channel): channel with `name = "sms"` and an in-memory delivery history.
- def SmsChannel.__init__(self): initializes `self.outbox` as an empty list of `(recipient, text)` tuples.
- def SmsChannel.send(self, recipient, text): appends text unchanged when length is at most 160; longer text is split into ordered parts prefixed `(i/n) `, with every final part length at most 160 and prefix length included.

notify/preferences.py
- Imports: none.
- class PreferenceStore: stores per-user channel opt-outs and optional quiet-hour ranges.
- def PreferenceStore.__init__(self): initializes empty preference storage; users without settings are not opted out and are never quiet.
- def PreferenceStore.set_opt_out(self, user, channel): marks that user opted out of the named channel; repeated calls are idempotent.
- def PreferenceStore.set_quiet_hours(self, user, start_hour, end_hour): sets a start-inclusive/end-exclusive hourly quiet range; hours must be integers 0 through 23 or raise ValueError, and equal hours mean no quiet period.
- def PreferenceStore.is_opted_out(self, user, channel): returns whether user has opted out of channel.
- def PreferenceStore.is_quiet(self, user, when): returns whether `when.hour` is in the user's range, including ranges that wrap midnight.

notify/dispatcher.py
- Imports: Channel from .channels and render from .templates.
- class Dispatcher: renders and routes notifications using channel mapping keys as channel names.
- def Dispatcher.__init__(self, channels, preferences, clock): stores dependencies, initializes pending deliveries and public `failures` list; clock must be callable and return a datetime.
- def Dispatcher.dispatch(self, user, template, context, channels=None): renders once, drops a same-user/same-rendered-text repeat less than 10 minutes old, then sends eligible selected channels or queues them during quiet hours; `channels=None` uses mapping order and unknown requested names raise KeyError.
- def Dispatcher.flush_pending(self): processes pending deliveries in FIFO order, retaining entries still in quiet hours and sending entries whose quiet hours have ended.
- Delivery attempts call `send` at most three times per channel; after three raised Exceptions, append `(channel_name, user, text, exception)` to `failures` and continue other channels.

notify/__init__.py
- Imports: Channel, EmailChannel, SmsChannel from .channels; Dispatcher from .dispatcher; PreferenceStore from .preferences; MissingField and render from .templates.
- Exports exactly Channel, Dispatcher, EmailChannel, MissingField, PreferenceStore, SmsChannel, and render.
```
