# Plan written with the tests

By openai (gpt-5.6-terra), 331 tokens in, 942 out.

```
class LRUCache(capacity): Creates an empty least-recently-used cache with the given maximum entry count; capacity must be an int (bool is not accepted) greater than 0, otherwise raises ValueError.
LRUCache.get(self, key, default=None): Returns the value for key and marks that key as most recently used; returns default for a missing key without changing cache contents or recency.
LRUCache.put(self, key, value): Stores value under key and marks key as most recently used; replacing an existing key updates its value without eviction, while inserting a new key at capacity evicts exactly the least recently used key.
Keys and values may be any hashable key and any value respectively, including None; a stored None is distinguishable from a missing key through get's supplied default.
```
