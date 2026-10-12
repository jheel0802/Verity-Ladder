# Plan only (no tests)

By openai (gpt-5.6-terra), 241 tokens in, 171 out.

```
class LRUCache:
    def __init__(self, capacity):
        Create an empty LRU cache with maximum entry count `capacity`; raise ValueError if capacity is not an int, is a bool, or is less than 1.

    def get(self, key, default=None):
        Return the value for `key` and mark it most recently used; return `default` without changing the cache when `key` is absent; propagate normal hashability errors for unhashable keys.

    def put(self, key, value):
        Insert or replace `key` with `value` and mark it most recently used; if inserting a new key at capacity, evict exactly the least recently used key; replacing an existing key does not evict; propagate normal hashability errors for unhashable keys.
```
