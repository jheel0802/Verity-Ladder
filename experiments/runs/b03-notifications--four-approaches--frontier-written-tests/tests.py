# test_notify_feature.py
from datetime import datetime, timedelta
import re

import pytest

from blog.triage_lab.notify import (
    Channel,
    Dispatcher,
    EmailChannel,
    MissingField,
    PreferenceStore,
    SmsChannel,
    render,
)


def test_render_replaces_values_and_escaped_braces():
    assert render("Hello {name}; number={number}", {"name": "Ada", "number": 7}) == (
        "Hello Ada; number=7"
    )
    assert render("{{name}} and {{}}", {"name": "Ada"}) == "{name} and {}"


def test_render_missing_name_raises_missing_field():
    with pytest.raises(MissingField) as exc_info:
        render("Hello {unknown}", {})

    assert exc_info.value.args == ("unknown",)


def test_channel_is_abstract_and_email_appends_exact_tuple():
    with pytest.raises(TypeError):
        Channel()

    outbox = []
    channel = EmailChannel(outbox)
    channel.send("ada@example.test", "hello")

    assert channel.name == "email"
    assert channel.outbox is outbox
    assert outbox == [("ada@example.test", "hello")]


def test_sms_short_text_is_one_message_and_long_text_counts_prefix():
    outbox = []
    sms = SmsChannel(outbox)

    sms.send("u", "x" * 160)
    assert outbox == [("u", "x" * 160)]

    sms.send("u", "y" * 161)
    assert outbox[1:] == [
        ("u", "(1/2) " + "y" * 154),
        ("u", "(2/2) " + "y" * 7),
    ]


def test_sms_many_parts_are_ordered_lossless_and_never_exceed_limit():
    outbox = []
    text = "z" * 1700
    SmsChannel(outbox).send("user", text)

    assert len(outbox) > 9
    recovered = []
    total = len(outbox)
    for index, (recipient, part) in enumerate(outbox, start=1):
        match = re.fullmatch(r"\((\d+)/(\d+)\) (.*)", part, flags=re.DOTALL)
        assert recipient == "user"
        assert match is not None
        assert int(match.group(1)) == index
        assert int(match.group(2)) == total
        assert len(part) <= 160
        recovered.append(match.group(3))
    assert "".join(recovered) == text


def test_preference_store_is_per_user_channel_and_handles_quiet_hours():
    preferences = PreferenceStore()
    preferences.set_opt_out("ada", "email")
    preferences.set_opt_out("ada", "sms", False)

    assert preferences.is_opted_out("ada", "email") is True
    assert preferences.is_opted_out("ada", "sms") is False
    assert preferences.is_opted_out("grace", "email") is False

    preferences.set_quiet_hours("ada", 22, 6)
    assert preferences.is_quiet("ada", datetime(2025, 1, 1, 22, 0)) is True
    assert preferences.is_quiet("ada", datetime(2025, 1, 2, 5, 59)) is True
    assert preferences.is_quiet("ada", datetime(2025, 1, 2, 6, 0)) is False
    assert preferences.is_quiet("grace", datetime(2025, 1, 1, 23, 0)) is False

    preferences.set_quiet_hours("grace", 9, 17)
    assert preferences.is_quiet("grace", datetime(2025, 1, 1, 8, 0)) is False
    assert preferences.is_quiet("grace", datetime(2025, 1, 1, 9, 0)) is True
    assert preferences.is_quiet("grace", datetime(2025, 1, 1, 17, 0)) is False


def test_preference_store_validates_hours_and_equal_hours_mean_all_day():
    preferences = PreferenceStore()

    with pytest.raises(ValueError):
        preferences.set_quiet_hours("u", -1, 5)
    with pytest.raises(ValueError):
        preferences.set_quiet_hours("u", 5, 24)

    preferences.set_quiet_hours("u", 12, 12)
    assert preferences.is_quiet("u", datetime(2025, 1, 1, 0, 0)) is True
    assert preferences.is_quiet("u", datetime(2025, 1, 1, 12, 0)) is True


def test_dispatch_renders_once_and_sends_to_all_configured_channels():
    class StringifiedOnce:
        def __init__(self):
            self.calls = 0

        def __str__(self):
            self.calls += 1
            return "Ada"

    now = [datetime(2025, 1, 1, 12, 0)]
    email_outbox = []
    sms_outbox = []
    value = StringifiedOnce()
    dispatcher = Dispatcher(
        {"email": EmailChannel(email_outbox), "sms": SmsChannel(sms_outbox)},
        PreferenceStore(),
        lambda: now[0],
    )

    dispatcher.dispatch("recipient", "Hello {name}", {"name": value})

    assert value.calls == 1
    assert email_outbox == [("recipient", "Hello Ada")]
    assert sms_outbox == [("recipient", "Hello Ada")]


def test_dispatch_respects_opt_out_selection_and_unknown_selected_channel():
    now = [datetime(2025, 1, 1, 12, 0)]
    email_outbox = []
    sms_outbox = []
    preferences = PreferenceStore()
    preferences.set_opt_out("u", "sms")
    dispatcher = Dispatcher(
        {"email": EmailChannel(email_outbox), "sms": SmsChannel(sms_outbox)},
        preferences,
        lambda: now[0],
    )

    dispatcher.dispatch("u", "first", {}, channels=["email"])
    dispatcher.dispatch("u", "second", {})
    assert email_outbox == [("u", "first"), ("u", "second")]
    assert sms_outbox == []

    with pytest.raises(KeyError):
        dispatcher.dispatch("u", "third", {}, channels=["push"])


def test_dispatch_holds_during_quiet_hours_and_flushes_after_end():
    now = [datetime(2025, 1, 1, 23, 0)]
    outbox = []
    preferences = PreferenceStore()
    preferences.set_quiet_hours("u", 22, 6)
    dispatcher = Dispatcher(
        {"email": EmailChannel(outbox)},
        preferences,
        lambda: now[0],
    )

    dispatcher.dispatch("u", "queued", {})
    assert outbox == []

    now[0] = datetime(2025, 1, 2, 5, 59)
    dispatcher.flush_pending()
    assert outbox == []

    now[0] = datetime(2025, 1, 2, 6, 0)
    dispatcher.flush_pending()
    assert outbox == [("u", "queued")]

    dispatcher.flush_pending()
    assert outbox == [("u", "queued")]


def test_dispatch_deduplicates_under_ten_minutes_but_allows_exact_boundary():
    now = [datetime(2025, 1, 1, 12, 0)]
    outbox = []
    dispatcher = Dispatcher(
        {"email": EmailChannel(outbox)}, PreferenceStore(), lambda: now[0]
    )

    dispatcher.dispatch("u", "same text", {})
    now[0] += timedelta(minutes=9, seconds=59)
    dispatcher.dispatch("u", "same text", {})
    now[0] += timedelta(seconds=1)
    dispatcher.dispatch("u", "same text", {})

    assert outbox == [("u", "same text"), ("u", "same text")]


def test_dispatch_retries_three_total_times_records_failure_and_continues():
    class EventuallyWorks(Channel):
        name = "eventual"

        def __init__(self):
            self.calls = 0
            self.outbox = []

        def send(self, recipient, text):
            self.calls += 1
            if self.calls < 3:
                raise RuntimeError("temporary")
            self.outbox.append((recipient, text))

    class AlwaysBroken(Channel):
        name = "broken"

        def __init__(self):
            self.calls = 0

        def send(self, recipient, text):
            self.calls += 1
            raise RuntimeError("permanent")

    now = [datetime(2025, 1, 1, 12, 0)]
    eventual = EventuallyWorks()
    broken = AlwaysBroken()
    email_outbox = []
    dispatcher = Dispatcher(
        {
            "eventual": eventual,
            "broken": broken,
            "email": EmailChannel(email_outbox),
        },
        PreferenceStore(),
        lambda: now[0],
    )

    dispatcher.dispatch("u", "notice", {})

    assert eventual.calls == 3
    assert eventual.outbox == [("u", "notice")]
    assert broken.calls == 3
    assert email_outbox == [("u", "notice")]
    assert len(dispatcher.failures) == 1
    user, channel_name, text, error = dispatcher.failures[0]
    assert (user, channel_name, text) == ("u", "broken", "notice")
    assert isinstance(error, RuntimeError)
    assert str(error) == "permanent"
