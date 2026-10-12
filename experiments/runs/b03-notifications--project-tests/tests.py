"""B-03 hidden tests: never shown to models. Quality beyond the project's own tests.
Part 1, exact checks: edge cases the description implies. Part 2, logic checks: generated inputs (fixed seed)
checked against a simple reference or rules every answer must follow.
Left out because the description does not decide them: quiet hours with start == end, an empty SMS,
an unknown channel name, whether the 10-minute window counts from the last sent or the last dropped message
(the generated repeats avoid that case), and whether 'retries up to 3 times' means 3 or 4 attempts (both accepted)."""
import random
import string
from datetime import datetime, timedelta

import pytest

from blog.triage_lab.notify import Channel, Dispatcher, EmailChannel, MissingField, PreferenceStore, SmsChannel, render


class Clock:
    def __init__(self, t):
        self.t = t

    def __call__(self):
        return self.t


def setup(t=datetime(2024, 5, 1, 12, 0)):
    email, sms, prefs, clock = EmailChannel(), SmsChannel(), PreferenceStore(), Clock(t)
    return Dispatcher({"email": email, "sms": sms}, prefs, clock), email, sms, prefs, clock


def texts(outbox):
    return [t for _, t in outbox]


# ---------------------------------------------------------------- part 1: exact checks

def test_double_braces_are_literal():
    assert render("{{x}} {name} }}", {"name": "Jo"}) == "{x} Jo }"


def test_template_of_only_escaped_braces():
    assert render("{{}}", {}) == "{}"


def test_same_placeholder_twice_and_non_string_values():
    assert render("{n}+{n}={total}", {"n": 2, "total": 4}) == "2+2=4"


def test_missingfield_is_an_exception_with_the_name():
    with pytest.raises(MissingField) as info:
        render("{a} {missing}", {"a": 1})
    assert "missing" in str(info.value)


def test_channel_cannot_be_created_directly():
    with pytest.raises(TypeError):
        Channel()


def test_sms_of_exactly_160_is_not_split():
    s = SmsChannel()
    s.send("555", "x" * 160)
    assert texts(s.outbox) == ["x" * 160]


def test_sms_of_161_splits_into_two_numbered_parts():
    s = SmsChannel()
    s.send("555", "x" * 161)
    parts = texts(s.outbox)
    assert len(parts) == 2 and parts[0].startswith("(1/2) ") and parts[1].startswith("(2/2) ")


def test_sms_with_ten_or_more_parts_keeps_every_part_within_160():
    s = SmsChannel()
    s.send("555", "y" * 2000)
    parts = texts(s.outbox)
    n = len(parts)
    assert n >= 10 and all(len(p) <= 160 for p in parts)
    assert all(p.startswith(f"({i}/{n}) ") for i, p in enumerate(parts, 1))


def test_two_channels_do_not_share_an_outbox():
    a, b = EmailChannel(), EmailChannel()
    a.send("a@x.com", "only-a")
    assert b.outbox == []


def test_empty_channel_selection_sends_nothing():
    d, email, sms, prefs, clock = setup()
    d.dispatch("u1", "Hi", {}, channels=[])
    assert email.outbox == [] and sms.outbox == []


def test_opt_out_is_per_user():
    d, email, sms, prefs, clock = setup()
    prefs.set_opt_out("u1", "sms")
    d.dispatch("u2", "Hi", {})
    assert sms.outbox == [("u2", "Hi")]


def test_quiet_hours_that_do_not_wrap():
    d, email, sms, prefs, clock = setup(datetime(2024, 5, 1, 12, 0))
    prefs.set_quiet_hours("u1", 9, 17)
    d.dispatch("u1", "Lunch", {}, channels=["email"])
    assert email.outbox == []
    clock.t = datetime(2024, 5, 1, 18, 0)
    d.flush_pending()
    assert email.outbox == [("u1", "Lunch")]


def test_flush_keeps_messages_still_in_quiet_hours():
    d, email, sms, prefs, clock = setup(datetime(2024, 5, 1, 23, 0))
    prefs.set_quiet_hours("u1", 22, 7)
    d.dispatch("u1", "Night", {}, channels=["email"])
    clock.t = datetime(2024, 5, 2, 3, 0)
    d.flush_pending()
    assert email.outbox == []
    clock.t = datetime(2024, 5, 2, 8, 0)
    d.flush_pending()
    d.flush_pending()  # a second flush must not send it again
    assert email.outbox == [("u1", "Night")]


def test_other_users_are_not_held_by_someone_elses_quiet_hours():
    d, email, sms, prefs, clock = setup(datetime(2024, 5, 1, 23, 0))
    prefs.set_quiet_hours("u1", 22, 7)
    d.dispatch("u2", "Hi", {}, channels=["email"])
    assert email.outbox == [("u2", "Hi")]


def test_channel_that_fails_once_succeeds_on_retry():
    class Flaky(Channel):
        name = "flaky"

        def __init__(self):
            self.calls, self.outbox = 0, []

        def send(self, recipient, text):
            self.calls += 1
            if self.calls == 1:
                raise RuntimeError("blip")
            self.outbox.append((recipient, text))

    f = Flaky()
    d = Dispatcher({"flaky": f}, PreferenceStore(), Clock(datetime(2024, 5, 1, 12, 0)))
    d.dispatch("u1", "Hi", {})
    assert f.outbox == [("u1", "Hi")] and d.failures == []


def test_always_failing_channel_is_tried_three_or_four_times():
    class Down(Channel):
        name = "down"

        def __init__(self):
            self.calls = 0

        def send(self, recipient, text):
            self.calls += 1
            raise RuntimeError("down")

    down = Down()
    d = Dispatcher({"down": down}, PreferenceStore(), Clock(datetime(2024, 5, 1, 12, 0)))
    d.dispatch("u1", "Hi", {})
    assert down.calls in (3, 4) and len(d.failures) == 1


def test_repeat_is_allowed_after_ten_minutes():
    d, email, sms, prefs, clock = setup()
    d.dispatch("u1", "Same", {}, channels=["email"])
    clock.t += timedelta(minutes=11)
    d.dispatch("u1", "Same", {}, channels=["email"])
    assert len(email.outbox) == 2


def test_different_rendered_text_is_not_a_repeat():
    d, email, sms, prefs, clock = setup()
    d.dispatch("u1", "Hi {name}", {"name": "A"}, channels=["email"])
    d.dispatch("u1", "Hi {name}", {"name": "B"}, channels=["email"])
    assert texts(email.outbox) == ["Hi A", "Hi B"]


def test_repeat_check_does_not_drop_the_second_channel():
    d, email, sms, prefs, clock = setup()
    d.dispatch("u1", "Both", {})
    assert email.outbox == [("u1", "Both")] and sms.outbox == [("u1", "Both")]


# ---------------------------------------------------------------- part 2: logic checks

RNG_SEED = 20261010


def random_template(rng):
    """Text with {name} placeholders and {{ }} escapes, plus the matching context."""
    names = rng.sample(["a", "user", "n", "code", "city", "x1"], rng.randint(0, 3))
    pieces = []
    for _ in range(rng.randint(1, 8)):
        r = rng.random()
        if r < 0.35 and names:
            pieces.append("{" + rng.choice(names) + "}")
        elif r < 0.5:
            pieces.append(rng.choice(["{{", "}}", "{{x}}"]))
        else:
            pieces.append("".join(rng.choice(string.ascii_letters + " .,!") for _ in range(rng.randint(1, 8))))
    context = {k: rng.choice([rng.randint(0, 999), "".join(rng.choice(string.ascii_lowercase) for _ in range(4))]) for k in names}
    return "".join(pieces), context


def test_generated_templates_match_python_format():
    rng = random.Random(RNG_SEED)
    wrong = []
    for _ in range(300):
        tpl, ctx = random_template(rng)
        want = tpl.format_map(ctx)  # Python's own format has exactly these rules for simple names
        try:
            got = render(tpl, ctx)
        except Exception as e:
            got = f"{type(e).__name__}: {e}"
        if got != want:
            wrong.append(f"render({tpl!r}, {ctx}) = {got!r}, expected {want!r}")
    assert not wrong, f"{len(wrong)} of 300 wrong, e.g. {wrong[:3]}"


def test_generated_missing_names_raise_missingfield():
    rng = random.Random(RNG_SEED + 1)
    wrong = []
    for _ in range(100):
        tpl, ctx = random_template(rng)
        tpl += " {absent}"
        try:
            render(tpl, ctx)
            wrong.append(tpl)
        except MissingField:
            pass
        except Exception as e:
            wrong.append(f"{tpl!r} raised {type(e).__name__}")
    assert not wrong, f"{len(wrong)} of 100 did not raise MissingField, e.g. {wrong[:3]}"


def test_generated_sms_lengths_split_correctly():
    rng = random.Random(RNG_SEED + 2)
    wrong = []
    for _ in range(300):
        text = "".join(rng.choice(string.ascii_letters + " ") for _ in range(rng.randint(1, 2500)))
        s = SmsChannel()
        s.send("555", text)
        parts = texts(s.outbox)
        if len(text) <= 160:
            ok = parts == [text]
        else:
            n = len(parts)
            ok = (
                n >= 2
                and all(len(p) <= 160 for p in parts)
                and all(p.startswith(f"({i}/{n}) ") for i, p in enumerate(parts, 1))
                and "".join(p[len(f"({i}/{n}) "):] for i, p in enumerate(parts, 1)) == text
            )
        if not ok:
            wrong.append(f"length {len(text)} -> {len(parts)} parts")
    assert not wrong, f"{len(wrong)} of 300 wrong, e.g. {wrong[:3]}"


def test_generated_repeat_sequences():
    """Bursts of the same message: the first of each burst is sent, repeats within it (all under 10 minutes) are dropped,
    bursts are 21+ minutes apart. Two users interleave, so the rule must be per user."""
    rng = random.Random(RNG_SEED + 3)
    for trial in range(30):
        d, email, sms, prefs, clock = setup(datetime(2024, 5, 1, 12, 0))
        events = []
        for user in ("u1", "u2"):
            t = datetime(2024, 5, 1, 12, 0) + timedelta(minutes=rng.randint(0, 5))
            for _ in range(rng.randint(1, 4)):
                events.append((t, user, True))
                gap = 0
                for _ in range(rng.randint(0, 2)):
                    gap += rng.randint(1, 4)
                    events.append((t + timedelta(minutes=gap), user, False))
                t += timedelta(minutes=gap + rng.randint(21, 60))
        events.sort(key=lambda e: e[0])
        expected = []
        for t, user, sent in events:
            clock.t = t
            d.dispatch(user, "Same text", {}, channels=["email"])
            if sent:
                expected.append(user)
        got = [u for u, _ in email.outbox]
        assert got == expected, f"trial {trial}: sent to {got}, expected {expected}"
