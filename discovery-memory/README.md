# @plaios/discovery-memory

The default in-memory PLAIOS capability registry. It keeps multiple registered versions, returns the latest by default, and replaces the index entry when the same ID and version are registered again.

```bash
pnpm add @plaios/discovery-memory --registry http://localhost:4873
```

## Search

An empty query returns the current catalog in registration order. A text query uses accent-insensitive whole words and a small set of common Italian and English equivalents. For example, “luci” matches “lights” and “previsioni” matches “forecast”. Literal tag filters remain case-insensitive and require every requested tag.

The registry indexes the manifest once on registration. An ID, function name or tag contributes 6 points per matching term, an example request 4, a description 2, and an input property or literal enum value 1. Each distinct term contributes its best score once. Ties keep registration order. Set `limit` to take only the highest-ranked results.

A nonempty query made up entirely of stop words returns no matches. Neither repeated words nor large serialized schemas increase a tool's weight. The ranking is local and deterministic. It does not invoke a model or execute a tool.
