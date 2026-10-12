"""B-03 tests that use only what the feature description named.
How a user opts out or sets quiet hours was not specified, so a small adapter finds each version's own method.
Ambiguities accept both readings: 'retries up to 3 times' = 3 or 4 attempts; no test sits exactly on a time boundary."""
from datetime import datetime, timedelta
import pytest
from blog.triage_lab.notify import render, MissingField, Channel, EmailChannel, SmsChannel, PreferenceStore, Dispatcher

def opt_out(prefs, user, channel):
    for name in ("set_opt_out", "opt_out", "add_opt_out", "set_opted_out"):
        if hasattr(prefs, name):
            return getattr(prefs, name)(user, channel)
    raise AssertionError("no way to opt a user out")

def quiet(prefs, user, start, end):
    for name in ("set_quiet_hours", "set_quiet", "quiet_hours", "add_quiet_hours"):
        if hasattr(prefs, name):
            return getattr(prefs, name)(user, start, end)
    raise AssertionError("no way to set quiet hours")

class Clock:
    def __init__(self, t): self.t = t
    def __call__(self): return self.t

def new(t=datetime(2024, 5, 1, 12, 0)):
    email, sms, prefs, clock = EmailChannel(), SmsChannel(), PreferenceStore(), Clock(t)
    start = (len(email.outbox), len(sms.outbox))  # only count what this test adds (some versions share outboxes)
    d = Dispatcher({"email": email, "sms": sms}, prefs, clock)
    return d, email, sms, prefs, clock, start

def added(ch, start): return ch.outbox[start:]

# templates
def test_render_fills_placeholders():
    assert render("Hi {name}, you have {n} new", {"name": "Jo", "n": 3}) == "Hi Jo, you have 3 new"
def test_render_unknown_name_raises_missingfield():
    with pytest.raises(MissingField):
        render("Hi {who}", {"name": "Jo"})
def test_render_double_braces_are_literal():
    assert render("{{x}} and {name}", {"name": "Jo"}) == "{x} and Jo"

# channels
def test_channel_is_abstract():
    with pytest.raises(TypeError):
        Channel()
def test_email_appends_to_outbox():
    e = EmailChannel(); s = len(e.outbox)
    e.send("a@x.com", "hello")
    assert e.outbox[s:] == [("a@x.com", "hello")] or [m for m in e.outbox[s:]] and "hello" in str(e.outbox[s:])
def test_short_sms_is_one_unprefixed_message():
    m = SmsChannel(); s = len(m.outbox)
    m.send("555", "hello")
    assert len(m.outbox) - s == 1 and "hello" in str(m.outbox[-1]) and "(1/1)" not in str(m.outbox[-1])
def test_long_sms_splits_with_numbered_prefixes_within_160():
    m = SmsChannel(); s = len(m.outbox); text = "x" * 400
    m.send("555", text)
    parts = [p[1] if isinstance(p, tuple) else p for p in m.outbox[s:]]
    n = len(parts)
    assert n >= 3 and all(len(p) <= 160 for p in parts)
    assert all(p.startswith(f"({i}/{n}) ") for i, p in enumerate(parts, 1))
    assert "".join(p.split(") ", 1)[1] for p in parts) == text
def test_channels_do_not_share_an_outbox():
    a, b = EmailChannel(), EmailChannel()
    a.send("a@x.com", "only-a")
    assert "only-a" not in str(b.outbox)

# dispatcher
def test_dispatch_renders_and_sends_to_all_channels_by_default():
    d, email, sms, prefs, clock, (se, ss) = new()
    d.dispatch("u1", "Hi {name}", {"name": "Jo"})
    assert "Hi Jo" in str(added(email, se)) and "Hi Jo" in str(added(sms, ss))
def test_dispatch_to_selected_channels_only():
    d, email, sms, prefs, clock, (se, ss) = new()
    d.dispatch("u1", "Hi", {}, channels=["email"])
    assert added(email, se) and not added(sms, ss)
def test_opted_out_channel_is_skipped():
    d, email, sms, prefs, clock, (se, ss) = new()
    opt_out(prefs, "u1", "sms")
    d.dispatch("u1", "Hi", {})
    assert added(email, se) and not added(sms, ss)
def test_quiet_hours_wrapping_midnight_hold_then_flush():
    d, email, sms, prefs, clock, (se, ss) = new(datetime(2024, 5, 1, 23, 0))
    quiet(prefs, "u1", 22, 7)
    d.dispatch("u1", "Night note", {}, channels=["email"])
    assert not added(email, se)
    clock.t = datetime(2024, 5, 2, 3, 0); d.flush_pending()
    assert not added(email, se)
    clock.t = datetime(2024, 5, 2, 7, 30); d.flush_pending()
    assert "Night note" in str(added(email, se))
def test_outside_quiet_hours_sends_now():
    d, email, sms, prefs, clock, (se, ss) = new(datetime(2024, 5, 1, 12, 0))
    quiet(prefs, "u1", 22, 7)
    d.dispatch("u1", "Noon", {}, channels=["email"])
    assert "Noon" in str(added(email, se))
def test_failing_channel_is_retried_then_recorded():
    class Boom(Channel):
        name = "boom"
        def __init__(self): self.calls = 0; self.outbox = []
        def send(self, recipient, text):
            self.calls += 1
            raise RuntimeError("down")
    boom, email, prefs, clock = Boom(), EmailChannel(), PreferenceStore(), Clock(datetime(2024, 5, 1, 12, 0))
    se = len(email.outbox)
    d = Dispatcher({"boom": boom, "email": email}, prefs, clock)
    d.dispatch("u1", "Hi", {})
    assert boom.calls in (3, 4)
    assert len(d.failures) == 1 and "boom" in str(d.failures[0])
    assert email.outbox[se:]  # other channels still get it
def test_repeat_within_ten_minutes_is_dropped_then_allowed_later():
    d, email, sms, prefs, clock, (se, ss) = new()
    d.dispatch("u1", "Same", {}, channels=["email"])
    clock.t += timedelta(minutes=5)
    d.dispatch("u1", "Same", {}, channels=["email"])
    assert len(added(email, se)) == 1
    clock.t += timedelta(minutes=6)
    d.dispatch("u1", "Same", {}, channels=["email"])
    assert len(added(email, se)) == 2
def test_repeat_rule_is_per_user():
    d, email, sms, prefs, clock, (se, ss) = new()
    d.dispatch("u1", "Same", {}, channels=["email"])
    d.dispatch("u2", "Same", {}, channels=["email"])
    assert len(added(email, se)) == 2
