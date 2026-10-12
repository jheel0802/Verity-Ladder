import pytest

from blog.triage_lab.feat_targets import LRUCache


@pytest.mark.parametrize("capacity", [0, -1, -100, 1.0, "1", None, True, False])
def test_constructor_rejects_non_positive_or_non_integer_capacity(capacity):
    with pytest.raises(ValueError):
        LRUCache(capacity)


def test_constructor_accepts_positive_integer_capacity():
    cache = LRUCache(2)

    assert cache.get("missing") is None


def test_get_returns_provided_default_for_missing_key():
    cache = LRUCache(1)
    fallback = object()

    assert cache.get("missing", fallback) is fallback


def test_put_and_get_store_values():
    cache = LRUCache(2)

    cache.put("first", 1)
    cache.put("second", "value")

    assert cache.get("first") == 1
    assert cache.get("second") == "value"


def test_get_marks_key_as_recently_used_before_eviction():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)

    assert cache.get("a") == 1
    cache.put("c", 3)

    assert cache.get("b", "evicted") == "evicted"
    assert cache.get("a") == 1
    assert cache.get("c") == 3


def test_put_existing_key_updates_value_and_marks_it_recently_used():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)

    cache.put("a", 10)
    cache.put("c", 3)

    assert cache.get("b", "evicted") == "evicted"
    assert cache.get("a") == 10
    assert cache.get("c") == 3


def test_put_existing_key_does_not_evict_another_key():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)

    cache.put("a", 10)

    assert cache.get("a") == 10
    assert cache.get("b") == 2


def test_new_entry_at_capacity_evicts_least_recently_used_key():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)

    cache.put("c", 3)

    assert cache.get("a", "evicted") == "evicted"
    assert cache.get("b") == 2
    assert cache.get("c") == 3


def test_capacity_one_evicts_previous_entry():
    cache = LRUCache(1)

    cache.put("a", 1)
    cache.put("b", 2)

    assert cache.get("a", "evicted") == "evicted"
    assert cache.get("b") == 2


def test_stored_none_value_is_returned_not_treated_as_missing():
    cache = LRUCache(1)
    fallback = object()

    cache.put("key", None)

    assert cache.get("key", fallback) is None


def test_missing_get_does_not_change_recency():
    cache = LRUCache(2)
    cache.put("a", 1)
    cache.put("b", 2)

    assert cache.get("missing", "fallback") == "fallback"
    cache.put("c", 3)

    assert cache.get("a", "evicted") == "evicted"
    assert cache.get("b") == 2
    assert cache.get("c") == 3
